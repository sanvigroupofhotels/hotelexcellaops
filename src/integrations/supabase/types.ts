export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      activity_log: {
        Row: {
          action: string
          actor_id: string | null
          actor_name: string | null
          actor_role: string | null
          after_state: Json | null
          before_state: Json | null
          correlation_id: string | null
          created_at: string
          deleted_at: string | null
          deleted_by: string | null
          entity_id: string | null
          entity_reference: string | null
          entity_type: string | null
          id: string
          metadata: Json | null
          occurred_at: string
          page: string
          property_id: string | null
          property_key: string | null
          source: string
          summary: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          after_state?: Json | null
          before_state?: Json | null
          correlation_id?: string | null
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          entity_id?: string | null
          entity_reference?: string | null
          entity_type?: string | null
          id?: string
          metadata?: Json | null
          occurred_at?: string
          page: string
          property_id?: string | null
          property_key?: string | null
          source?: string
          summary?: string | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          after_state?: Json | null
          before_state?: Json | null
          correlation_id?: string | null
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          entity_id?: string | null
          entity_reference?: string | null
          entity_type?: string | null
          id?: string
          metadata?: Json | null
          occurred_at?: string
          page?: string
          property_id?: string | null
          property_key?: string | null
          source?: string
          summary?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "activity_log_property_key_fkey"
            columns: ["property_key"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      app_settings: {
        Row: {
          key: string
          updated_at: string
          value: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          key: string
          updated_at?: string
          value: NonNullable<Json>
        }
        Update: {
          key?: string
          updated_at?: string
          value?: NonNullable<Json>
        }
        Relationships: []
      }
      booking_activities: {
        Row: {
          action: string
          actor_id: string | null
          actor_name: string | null
          actor_role: string | null
          booking_id: string
          created_at: string
          deleted_at: string | null
          deleted_by: string | null
          from_status: string | null
          id: string
          metadata: Json | null
          notes: string | null
          to_status: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          booking_id: string
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          from_status?: string | null
          id?: string
          metadata?: Json | null
          notes?: string | null
          to_status?: string | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          booking_id?: string
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          from_status?: string | null
          id?: string
          metadata?: Json | null
          notes?: string | null
          to_status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "booking_activities_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
        ]
      }
      booking_charges: {
        Row: {
          added_by: string | null
          amount: number
          booking_id: string
          category: string
          created_at: string
          id: string
          item_id: string | null
          notes: string | null
          occurred_at: string
          other_description: string | null
          price_overridden: boolean
          quantity: number
          sac_code: string | null
          standard_unit_price: number | null
          tax_amount: number
          tax_rate: number
          taxable_amount: number | null
          unit_price: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          added_by?: string | null
          amount?: number
          booking_id: string
          category: string
          created_at?: string
          id?: string
          item_id?: string | null
          notes?: string | null
          occurred_at?: string
          other_description?: string | null
          price_overridden?: boolean
          quantity?: number
          sac_code?: string | null
          standard_unit_price?: number | null
          tax_amount?: number
          tax_rate?: number
          taxable_amount?: number | null
          unit_price?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          added_by?: string | null
          amount?: number
          booking_id?: string
          category?: string
          created_at?: string
          id?: string
          item_id?: string | null
          notes?: string | null
          occurred_at?: string
          other_description?: string | null
          price_overridden?: boolean
          quantity?: number
          sac_code?: string | null
          standard_unit_price?: number | null
          tax_amount?: number
          tax_rate?: number
          taxable_amount?: number | null
          unit_price?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "booking_charges_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "booking_charges_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "booking_items"
            referencedColumns: ["id"]
          },
        ]
      }
      booking_item_activities: {
        Row: {
          action: string
          actor_id: string | null
          actor_name: string | null
          actor_role: string | null
          booking_id: string
          created_at: string
          field: string | null
          id: string
          item_id: string
          metadata: Json | null
          new_value: string | null
          old_value: string | null
          summary: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          booking_id: string
          created_at?: string
          field?: string | null
          id?: string
          item_id: string
          metadata?: Json | null
          new_value?: string | null
          old_value?: string | null
          summary?: string | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          booking_id?: string
          created_at?: string
          field?: string | null
          id?: string
          item_id?: string
          metadata?: Json | null
          new_value?: string | null
          old_value?: string | null
          summary?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "booking_item_activities_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "booking_item_activities_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "booking_items"
            referencedColumns: ["id"]
          },
        ]
      }
      booking_items: {
        Row: {
          added_during_stay: boolean
          adults: number
          assigned_room_id: string | null
          booking_id: string
          breakfast_included: boolean
          check_in: string
          check_out: string
          checked_in_at: string | null
          checked_out_at: string | null
          children: number
          created_at: string
          drivers: number
          early_check_in: boolean
          early_check_in_override: number | null
          early_check_in_slot: string | null
          extra_adults: number
          extra_bed: number
          id: string
          item_status: Database["public"]["Enums"]["booking_item_status"]
          late_check_out: boolean
          late_check_out_override: number | null
          late_check_out_slot: string | null
          nights: number | null
          notes: string | null
          operational_notes: string | null
          pet_size: string
          position: number
          primary_occupant_name: string | null
          primary_phone: string | null
          property_id: string
          rate: number
          removed_at: string | null
          removed_reason: string | null
          room_type: string
          rooms: number
          subtotal: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          added_during_stay?: boolean
          adults?: number
          assigned_room_id?: string | null
          booking_id: string
          breakfast_included?: boolean
          check_in: string
          check_out: string
          checked_in_at?: string | null
          checked_out_at?: string | null
          children?: number
          created_at?: string
          drivers?: number
          early_check_in?: boolean
          early_check_in_override?: number | null
          early_check_in_slot?: string | null
          extra_adults?: number
          extra_bed?: number
          id?: string
          item_status?: Database["public"]["Enums"]["booking_item_status"]
          late_check_out?: boolean
          late_check_out_override?: number | null
          late_check_out_slot?: string | null
          nights?: never
          notes?: string | null
          operational_notes?: string | null
          pet_size?: string
          position?: number
          primary_occupant_name?: string | null
          primary_phone?: string | null
          property_id?: string
          rate?: number
          removed_at?: string | null
          removed_reason?: string | null
          room_type?: string
          rooms?: number
          subtotal?: number
          updated_at?: string
        }
        Update: {
          added_during_stay?: boolean
          adults?: number
          assigned_room_id?: string | null
          booking_id?: string
          breakfast_included?: boolean
          check_in?: string
          check_out?: string
          checked_in_at?: string | null
          checked_out_at?: string | null
          children?: number
          created_at?: string
          drivers?: number
          early_check_in?: boolean
          early_check_in_override?: number | null
          early_check_in_slot?: string | null
          extra_adults?: number
          extra_bed?: number
          id?: string
          item_status?: Database["public"]["Enums"]["booking_item_status"]
          late_check_out?: boolean
          late_check_out_override?: number | null
          late_check_out_slot?: string | null
          nights?: never
          notes?: string | null
          operational_notes?: string | null
          pet_size?: string
          position?: number
          primary_occupant_name?: string | null
          primary_phone?: string | null
          property_id?: string
          rate?: number
          removed_at?: string | null
          removed_reason?: string | null
          room_type?: string
          rooms?: number
          subtotal?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "booking_items_assigned_room_id_fkey"
            columns: ["assigned_room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "booking_items_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "booking_items_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      booking_payment_activities: {
        Row: {
          action: string
          actor_id: string | null
          actor_name: string | null
          actor_role: string | null
          booking_id: string
          created_at: string
          deleted_at: string | null
          deleted_by: string | null
          field: string | null
          id: string
          new_value: string | null
          old_value: string | null
          payment_id: string | null
          summary: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          booking_id: string
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          field?: string | null
          id?: string
          new_value?: string | null
          old_value?: string | null
          payment_id?: string | null
          summary: string
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          booking_id?: string
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          field?: string | null
          id?: string
          new_value?: string | null
          old_value?: string | null
          payment_id?: string | null
          summary?: string
        }
        Relationships: []
      }
      booking_payments: {
        Row: {
          amount: number
          booking_id: string
          collected_by: string
          created_at: string
          customer_id: string | null
          id: string
          is_refund: boolean
          notes: string | null
          occurred_at: string
          ocr_amount_unverified: boolean | null
          ocr_corrections: Json | null
          ocr_data: Json | null
          ocr_extracted_payee: string | null
          ocr_extracted_text: string | null
          ocr_flag_cleared_at: string | null
          ocr_flag_cleared_by: string | null
          ocr_image_path: string | null
          ocr_payee_unverified: boolean | null
          ocr_verified_at: string | null
          ota_import_key: string | null
          paid_to: string | null
          payment_mode: string
          razorpay_method: string | null
          razorpay_order_id: string | null
          razorpay_payment_id: string | null
          razorpay_signature: string | null
          refund_reason: string | null
          updated_at: string
          user_id: string
          utr: string | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          booking_id: string
          collected_by: string
          created_at?: string
          customer_id?: string | null
          id?: string
          is_refund?: boolean
          notes?: string | null
          occurred_at?: string
          ocr_amount_unverified?: boolean | null
          ocr_corrections?: Json | null
          ocr_data?: Json | null
          ocr_extracted_payee?: string | null
          ocr_extracted_text?: string | null
          ocr_flag_cleared_at?: string | null
          ocr_flag_cleared_by?: string | null
          ocr_image_path?: string | null
          ocr_payee_unverified?: boolean | null
          ocr_verified_at?: string | null
          ota_import_key?: string | null
          paid_to?: string | null
          payment_mode: string
          razorpay_method?: string | null
          razorpay_order_id?: string | null
          razorpay_payment_id?: string | null
          razorpay_signature?: string | null
          refund_reason?: string | null
          updated_at?: string
          user_id: string
          utr?: string | null
        }
        Update: {
          amount?: number
          booking_id?: string
          collected_by?: string
          created_at?: string
          customer_id?: string | null
          id?: string
          is_refund?: boolean
          notes?: string | null
          occurred_at?: string
          ocr_amount_unverified?: boolean | null
          ocr_corrections?: Json | null
          ocr_data?: Json | null
          ocr_extracted_payee?: string | null
          ocr_extracted_text?: string | null
          ocr_flag_cleared_at?: string | null
          ocr_flag_cleared_by?: string | null
          ocr_image_path?: string | null
          ocr_payee_unverified?: boolean | null
          ocr_verified_at?: string | null
          ota_import_key?: string | null
          paid_to?: string | null
          payment_mode?: string
          razorpay_method?: string | null
          razorpay_order_id?: string | null
          razorpay_payment_id?: string | null
          razorpay_signature?: string | null
          refund_reason?: string | null
          updated_at?: string
          user_id?: string
          utr?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "booking_payments_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "booking_payments_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      booking_room_assignments: {
        Row: {
          booking_id: string
          created_at: string
          end_date: string
          ended_reason: string | null
          id: string
          item_id: string | null
          room_id: string
          start_date: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          booking_id: string
          created_at?: string
          end_date: string
          ended_reason?: string | null
          id?: string
          item_id?: string | null
          room_id: string
          start_date: string
          user_id: string
        }
        Update: {
          booking_id?: string
          created_at?: string
          end_date?: string
          ended_reason?: string | null
          id?: string
          item_id?: string | null
          room_id?: string
          start_date?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "booking_room_assignments_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "booking_room_assignments_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "booking_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "booking_room_assignments_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      booking_tokens: {
        Row: {
          booking_id: string
          created_at: string
          expires_at: string | null
          id: string
          last_accessed_at: string | null
          revoked_at: string | null
          scope: string
          token: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          booking_id: string
          created_at?: string
          expires_at?: string | null
          id?: string
          last_accessed_at?: string | null
          revoked_at?: string | null
          scope?: string
          token: string
          updated_at?: string
          user_id: string
        }
        Update: {
          booking_id?: string
          created_at?: string
          expires_at?: string | null
          id?: string
          last_accessed_at?: string | null
          revoked_at?: string | null
          scope?: string
          token?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "booking_tokens_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
        ]
      }
      bookings: {
        Row: {
          adults: number
          advance_paid: number
          allow_full_payment: boolean
          allow_part_payment: boolean
          allow_pay_at_hotel: boolean
          amount: number
          attribution: Json | null
          attribution_captured_at: string | null
          booking_reference: string
          cancel_reason: string | null
          cancel_refund_amount: number | null
          cancel_refund_at: string | null
          cancel_refund_mode: string | null
          check_in: string
          check_out: string
          checkout_override_at: string | null
          checkout_override_balance: number | null
          checkout_override_by: string | null
          checkout_override_reason: string | null
          children: number
          created_at: string
          customer_id: string
          deleted_at: string | null
          deleted_by: string | null
          deletion_reason: string | null
          discount: number
          draft_expires_at: string | null
          email: string | null
          emergency_contact_name: string | null
          emergency_contact_phone: string | null
          expected_arrival_at: string | null
          expected_departure_at: string | null
          external_ref: string | null
          gateway_order_id: string | null
          gateway_payment_id: string | null
          guest_name: string
          guests: number
          id: string
          integration_id: string | null
          internal_notes: string | null
          lead_id: string | null
          lead_source: string | null
          nights: number | null
          notes: string | null
          part_payment_type: string
          part_payment_value: number
          pay_at_hotel: boolean
          payment_status: string
          phone: string | null
          property_id: string
          room_details: string | null
          room_id: string | null
          security_deposit_amount: number
          security_deposit_notes: string | null
          security_deposit_refund_mode: string | null
          security_deposit_refunded_at: string | null
          security_deposit_status: string
          source_channel: string
          source_quote_id: string | null
          special_requests: string | null
          status: Database["public"]["Enums"]["booking_status"]
          subtotal: number
          tax_rate: number
          taxes: number
          taxes_included: boolean
          total_override: number | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          adults?: number
          advance_paid?: number
          allow_full_payment?: boolean
          allow_part_payment?: boolean
          allow_pay_at_hotel?: boolean
          amount?: number
          attribution?: Json | null
          attribution_captured_at?: string | null
          booking_reference?: string
          cancel_reason?: string | null
          cancel_refund_amount?: number | null
          cancel_refund_at?: string | null
          cancel_refund_mode?: string | null
          check_in: string
          check_out: string
          checkout_override_at?: string | null
          checkout_override_balance?: number | null
          checkout_override_by?: string | null
          checkout_override_reason?: string | null
          children?: number
          created_at?: string
          customer_id: string
          deleted_at?: string | null
          deleted_by?: string | null
          deletion_reason?: string | null
          discount?: number
          draft_expires_at?: string | null
          email?: string | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          expected_arrival_at?: string | null
          expected_departure_at?: string | null
          external_ref?: string | null
          gateway_order_id?: string | null
          gateway_payment_id?: string | null
          guest_name: string
          guests?: number
          id?: string
          integration_id?: string | null
          internal_notes?: string | null
          lead_id?: string | null
          lead_source?: string | null
          nights?: never
          notes?: string | null
          part_payment_type?: string
          part_payment_value?: number
          pay_at_hotel?: boolean
          payment_status?: string
          phone?: string | null
          property_id?: string
          room_details?: string | null
          room_id?: string | null
          security_deposit_amount?: number
          security_deposit_notes?: string | null
          security_deposit_refund_mode?: string | null
          security_deposit_refunded_at?: string | null
          security_deposit_status?: string
          source_channel?: string
          source_quote_id?: string | null
          special_requests?: string | null
          status?: Database["public"]["Enums"]["booking_status"]
          subtotal?: number
          tax_rate?: number
          taxes?: number
          taxes_included?: boolean
          total_override?: number | null
          updated_at?: string
          user_id: string
        }
        Update: {
          adults?: number
          advance_paid?: number
          allow_full_payment?: boolean
          allow_part_payment?: boolean
          allow_pay_at_hotel?: boolean
          amount?: number
          attribution?: Json | null
          attribution_captured_at?: string | null
          booking_reference?: string
          cancel_reason?: string | null
          cancel_refund_amount?: number | null
          cancel_refund_at?: string | null
          cancel_refund_mode?: string | null
          check_in?: string
          check_out?: string
          checkout_override_at?: string | null
          checkout_override_balance?: number | null
          checkout_override_by?: string | null
          checkout_override_reason?: string | null
          children?: number
          created_at?: string
          customer_id?: string
          deleted_at?: string | null
          deleted_by?: string | null
          deletion_reason?: string | null
          discount?: number
          draft_expires_at?: string | null
          email?: string | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          expected_arrival_at?: string | null
          expected_departure_at?: string | null
          external_ref?: string | null
          gateway_order_id?: string | null
          gateway_payment_id?: string | null
          guest_name?: string
          guests?: number
          id?: string
          integration_id?: string | null
          internal_notes?: string | null
          lead_id?: string | null
          lead_source?: string | null
          nights?: never
          notes?: string | null
          part_payment_type?: string
          part_payment_value?: number
          pay_at_hotel?: boolean
          payment_status?: string
          phone?: string | null
          property_id?: string
          room_details?: string | null
          room_id?: string | null
          security_deposit_amount?: number
          security_deposit_notes?: string | null
          security_deposit_refund_mode?: string | null
          security_deposit_refunded_at?: string | null
          security_deposit_status?: string
          source_channel?: string
          source_quote_id?: string | null
          special_requests?: string | null
          status?: Database["public"]["Enums"]["booking_status"]
          subtotal?: number
          tax_rate?: number
          taxes?: number
          taxes_included?: boolean
          total_override?: number | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bookings_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_integration_id_fkey"
            columns: ["integration_id"]
            isOneToOne: false
            referencedRelation: "integrations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_source_quote_id_fkey"
            columns: ["source_quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_audit_activities: {
        Row: {
          action: string
          actor_id: string | null
          actor_name: string | null
          actor_role: string | null
          audit_close_id: string | null
          closed_through_date: string | null
          created_at: string
          id: string
          reason: string | null
          summary: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          audit_close_id?: string | null
          closed_through_date?: string | null
          created_at?: string
          id?: string
          reason?: string | null
          summary?: string | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          audit_close_id?: string | null
          closed_through_date?: string | null
          created_at?: string
          id?: string
          reason?: string | null
          summary?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cash_audit_activities_audit_close_id_fkey"
            columns: ["audit_close_id"]
            isOneToOne: false
            referencedRelation: "cash_audit_closes"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_audit_closes: {
        Row: {
          active: boolean
          closed_at: string
          closed_by: string | null
          closed_by_name: string | null
          closed_through_date: string
          created_at: string
          id: string
          property_id: string
          reopen_reason: string | null
          reopened_at: string | null
          reopened_by: string | null
          reopened_by_name: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          closed_at?: string
          closed_by?: string | null
          closed_by_name?: string | null
          closed_through_date: string
          created_at?: string
          id?: string
          property_id?: string
          reopen_reason?: string | null
          reopened_at?: string | null
          reopened_by?: string | null
          reopened_by_name?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          closed_at?: string
          closed_by?: string | null
          closed_by_name?: string | null
          closed_through_date?: string
          created_at?: string
          id?: string
          property_id?: string
          reopen_reason?: string | null
          reopened_at?: string | null
          reopened_by?: string | null
          reopened_by_name?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_audit_closes_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_transactions: {
        Row: {
          active: boolean
          amount: number
          booking_id: string | null
          booking_payment_id: string | null
          created_at: string
          customer_id: string | null
          description: string | null
          guest_mobile: string | null
          guest_name: string | null
          id: string
          kind: string
          modified_by: string | null
          notes: string | null
          occurred_at: string
          property_id: string
          room_number: string | null
          staff_id: string | null
          staff_name: string | null
          type_name: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          amount: number
          booking_id?: string | null
          booking_payment_id?: string | null
          created_at?: string
          customer_id?: string | null
          description?: string | null
          guest_mobile?: string | null
          guest_name?: string | null
          id?: string
          kind: string
          modified_by?: string | null
          notes?: string | null
          occurred_at?: string
          property_id?: string
          room_number?: string | null
          staff_id?: string | null
          staff_name?: string | null
          type_name: string
          updated_at?: string
          user_id: string
        }
        Update: {
          active?: boolean
          amount?: number
          booking_id?: string | null
          booking_payment_id?: string | null
          created_at?: string
          customer_id?: string | null
          description?: string | null
          guest_mobile?: string | null
          guest_name?: string | null
          id?: string
          kind?: string
          modified_by?: string | null
          notes?: string | null
          occurred_at?: string
          property_id?: string
          room_number?: string | null
          staff_id?: string | null
          staff_name?: string | null
          type_name?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_transactions_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_tx_activities: {
        Row: {
          action: string
          actor_id: string | null
          actor_name: string | null
          actor_role: string | null
          created_at: string
          field: string | null
          id: string
          new_value: string | null
          old_value: string | null
          summary: string | null
          tx_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          created_at?: string
          field?: string | null
          id?: string
          new_value?: string | null
          old_value?: string | null
          summary?: string | null
          tx_id: string
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          created_at?: string
          field?: string | null
          id?: string
          new_value?: string | null
          old_value?: string | null
          summary?: string | null
          tx_id?: string
        }
        Relationships: []
      }
      cash_tx_attachments: {
        Row: {
          created_at: string
          file_size: number | null
          id: string
          mime_type: string
          original_filename: string | null
          storage_path: string
          tx_id: string
          uploaded_by: string | null
          uploaded_by_name: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          file_size?: number | null
          id?: string
          mime_type: string
          original_filename?: string | null
          storage_path: string
          tx_id: string
          uploaded_by?: string | null
          uploaded_by_name?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          file_size?: number | null
          id?: string
          mime_type?: string
          original_filename?: string | null
          storage_path?: string
          tx_id?: string
          uploaded_by?: string | null
          uploaded_by_name?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_tx_attachments_tx_id_fkey"
            columns: ["tx_id"]
            isOneToOne: false
            referencedRelation: "cash_transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      charge_catalog: {
        Row: {
          active: boolean
          application_mode: string
          auto_consume_qty: number
          created_at: string
          default_price: number
          gst_rate_percent: number
          id: string
          inventory_item_id: string | null
          key: string
          label: string
          property_id: string
          sac_code: string | null
          sort_order: number
          tax_inclusive: boolean
          taxable: boolean
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          application_mode?: string
          auto_consume_qty?: number
          created_at?: string
          default_price?: number
          gst_rate_percent?: number
          id?: string
          inventory_item_id?: string | null
          key: string
          label: string
          property_id?: string
          sac_code?: string | null
          sort_order?: number
          tax_inclusive?: boolean
          taxable?: boolean
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          active?: boolean
          application_mode?: string
          auto_consume_qty?: number
          created_at?: string
          default_price?: number
          gst_rate_percent?: number
          id?: string
          inventory_item_id?: string | null
          key?: string
          label?: string
          property_id?: string
          sac_code?: string | null
          sort_order?: number
          tax_inclusive?: boolean
          taxable?: boolean
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "charge_catalog_inventory_item_id_fkey"
            columns: ["inventory_item_id"]
            isOneToOne: false
            referencedRelation: "inventory_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "charge_catalog_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      complaint_activities: {
        Row: {
          action: string
          actor_id: string | null
          actor_name: string | null
          actor_role: string | null
          complaint_id: string
          created_at: string
          field: string | null
          id: string
          new_value: string | null
          old_value: string | null
          summary: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          complaint_id: string
          created_at?: string
          field?: string | null
          id?: string
          new_value?: string | null
          old_value?: string | null
          summary?: string | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          complaint_id?: string
          created_at?: string
          field?: string | null
          id?: string
          new_value?: string | null
          old_value?: string | null
          summary?: string | null
        }
        Relationships: []
      }
      complaint_categories: {
        Row: {
          active: boolean
          created_at: string
          id: string
          name: string
          property_id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          name: string
          property_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          name?: string
          property_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "complaint_categories_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      complaints: {
        Row: {
          assigned_to_name: string | null
          assigned_to_staff_id: string | null
          booking_id: string | null
          category: string
          category_other: string | null
          closed_at: string | null
          complaint_number: string
          complaint_type: Database["public"]["Enums"]["complaint_type"]
          created_at: string
          customer_id: string | null
          description: string
          entered_by_name: string | null
          entered_by_staff_id: string | null
          guest_impacted: boolean
          id: string
          issue_type: string | null
          photo_paths: string[]
          priority: Database["public"]["Enums"]["complaint_priority"]
          property_id: string
          request_source: string
          resolution_notes: string | null
          resolved_at: string | null
          resolved_by_name: string | null
          resolved_by_staff_id: string | null
          room_number: string | null
          sla_due_at: string | null
          sla_minutes: number | null
          status: Database["public"]["Enums"]["complaint_status"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          assigned_to_name?: string | null
          assigned_to_staff_id?: string | null
          booking_id?: string | null
          category: string
          category_other?: string | null
          closed_at?: string | null
          complaint_number?: string
          complaint_type?: Database["public"]["Enums"]["complaint_type"]
          created_at?: string
          customer_id?: string | null
          description: string
          entered_by_name?: string | null
          entered_by_staff_id?: string | null
          guest_impacted?: boolean
          id?: string
          issue_type?: string | null
          photo_paths?: string[]
          priority?: Database["public"]["Enums"]["complaint_priority"]
          property_id?: string
          request_source?: string
          resolution_notes?: string | null
          resolved_at?: string | null
          resolved_by_name?: string | null
          resolved_by_staff_id?: string | null
          room_number?: string | null
          sla_due_at?: string | null
          sla_minutes?: number | null
          status?: Database["public"]["Enums"]["complaint_status"]
          updated_at?: string
          user_id: string
        }
        Update: {
          assigned_to_name?: string | null
          assigned_to_staff_id?: string | null
          booking_id?: string | null
          category?: string
          category_other?: string | null
          closed_at?: string | null
          complaint_number?: string
          complaint_type?: Database["public"]["Enums"]["complaint_type"]
          created_at?: string
          customer_id?: string | null
          description?: string
          entered_by_name?: string | null
          entered_by_staff_id?: string | null
          guest_impacted?: boolean
          id?: string
          issue_type?: string | null
          photo_paths?: string[]
          priority?: Database["public"]["Enums"]["complaint_priority"]
          property_id?: string
          request_source?: string
          resolution_notes?: string | null
          resolved_at?: string | null
          resolved_by_name?: string | null
          resolved_by_staff_id?: string | null
          room_number?: string | null
          sla_due_at?: string | null
          sla_minutes?: number | null
          status?: Database["public"]["Enums"]["complaint_status"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "complaints_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "complaints_resolved_by_staff_id_fkey"
            columns: ["resolved_by_staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      conversion_events: {
        Row: {
          attempts: number
          attribution: Json | null
          booking_id: string | null
          booking_reference: string
          channel: string
          created_at: string
          currency: string
          event_name: string
          id: string
          idempotency_key: string
          last_error: string | null
          lease_expires_at: string | null
          lease_token: string | null
          max_attempts: number
          next_retry_at: string
          payload: NonNullable<Json>
          property_id: string
          sent_at: string | null
          status: Database["public"]["Enums"]["conversion_event_status"]
          updated_at: string
          value_inr: number
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          attribution?: Json | null
          booking_id?: string | null
          booking_reference: string
          channel: string
          created_at?: string
          currency?: string
          event_name: string
          id?: string
          idempotency_key: string
          last_error?: string | null
          lease_expires_at?: string | null
          lease_token?: string | null
          max_attempts?: number
          next_retry_at?: string
          payload: NonNullable<Json>
          property_id: string
          sent_at?: string | null
          status?: Database["public"]["Enums"]["conversion_event_status"]
          updated_at?: string
          value_inr?: number
        }
        Update: {
          attempts?: number
          attribution?: Json | null
          booking_id?: string | null
          booking_reference?: string
          channel?: string
          created_at?: string
          currency?: string
          event_name?: string
          id?: string
          idempotency_key?: string
          last_error?: string | null
          lease_expires_at?: string | null
          lease_token?: string | null
          max_attempts?: number
          next_retry_at?: string
          payload?: NonNullable<Json>
          property_id?: string
          sent_at?: string | null
          status?: Database["public"]["Enums"]["conversion_event_status"]
          updated_at?: string
          value_inr?: number
        }
        Relationships: [
          {
            foreignKeyName: "conversion_events_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
        ]
      }
      copilot_interactions: {
        Row: {
          created_at: string
          extracted_intent: Json | null
          id: string
          input_mode: string
          property_id: string
          raw_prompt: string
          resulting_booking_reference: string | null
          staff_name: string
          staff_role: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          extracted_intent?: Json | null
          id?: string
          input_mode: string
          property_id?: string
          raw_prompt: string
          resulting_booking_reference?: string | null
          staff_name: string
          staff_role: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          extracted_intent?: Json | null
          id?: string
          input_mode?: string
          property_id?: string
          raw_prompt?: string
          resulting_booking_reference?: string | null
          staff_name?: string
          staff_role?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "copilot_interactions_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      crm_outbound_emails: {
        Row: {
          body_html: string | null
          body_text: string
          created_at: string
          error: string | null
          event: string
          id: string
          lead_id: string | null
          property_id: string
          recipients: NonNullable<Json>
          sent_at: string | null
          status: string
          subject: string
        }
        ComputedFields: never
        Insert: {
          body_html?: string | null
          body_text: string
          created_at?: string
          error?: string | null
          event: string
          id?: string
          lead_id?: string | null
          property_id: string
          recipients?: NonNullable<Json>
          sent_at?: string | null
          status?: string
          subject: string
        }
        Update: {
          body_html?: string | null
          body_text?: string
          created_at?: string
          error?: string | null
          event?: string
          id?: string
          lead_id?: string | null
          property_id?: string
          recipients?: NonNullable<Json>
          sent_at?: string | null
          status?: string
          subject?: string
        }
        Relationships: [
          {
            foreignKeyName: "crm_outbound_emails_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "crm_outbound_emails_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_phones: {
        Row: {
          created_at: string
          customer_id: string
          id: string
          is_primary: boolean
          label: string | null
          phone: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          customer_id: string
          id?: string
          is_primary?: boolean
          label?: string | null
          phone: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          customer_id?: string
          id?: string
          is_primary?: boolean
          label?: string | null
          phone?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_phones_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      customers: {
        Row: {
          anniversary: string | null
          birthday: string | null
          booking_probability: number
          city: string | null
          company_address: string | null
          company_name: string | null
          country: string | null
          created_at: string
          customer_reference: string
          email: string | null
          email_marketing_opt_in: boolean | null
          emergency_contact_name: string | null
          emergency_contact_phone: string | null
          first_contact_date: string
          first_lead_at: string | null
          gst_number: string | null
          guest_name: string
          guest_type: string | null
          id: string
          internal_notes: string | null
          last_stay_date: string | null
          lead_count: number
          lead_source: string | null
          lost_reason: string | null
          marketing_consent_source: string | null
          marketing_consent_updated_at: string | null
          next_action: string | null
          next_followup_date: string | null
          payment_status: string | null
          phone: string | null
          preferred_food: string | null
          preferred_room: string | null
          special_notes: string | null
          state: string | null
          status: string
          tags: string[]
          total_bookings: number
          total_quotes: number
          total_revenue: number
          updated_at: string
          user_id: string
          whatsapp_marketing_opt_in: boolean | null
        }
        ComputedFields: never
        Insert: {
          anniversary?: string | null
          birthday?: string | null
          booking_probability?: number
          city?: string | null
          company_address?: string | null
          company_name?: string | null
          country?: string | null
          created_at?: string
          customer_reference?: string
          email?: string | null
          email_marketing_opt_in?: boolean | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          first_contact_date?: string
          first_lead_at?: string | null
          gst_number?: string | null
          guest_name: string
          guest_type?: string | null
          id?: string
          internal_notes?: string | null
          last_stay_date?: string | null
          lead_count?: number
          lead_source?: string | null
          lost_reason?: string | null
          marketing_consent_source?: string | null
          marketing_consent_updated_at?: string | null
          next_action?: string | null
          next_followup_date?: string | null
          payment_status?: string | null
          phone?: string | null
          preferred_food?: string | null
          preferred_room?: string | null
          special_notes?: string | null
          state?: string | null
          status?: string
          tags?: string[]
          total_bookings?: number
          total_quotes?: number
          total_revenue?: number
          updated_at?: string
          user_id: string
          whatsapp_marketing_opt_in?: boolean | null
        }
        Update: {
          anniversary?: string | null
          birthday?: string | null
          booking_probability?: number
          city?: string | null
          company_address?: string | null
          company_name?: string | null
          country?: string | null
          created_at?: string
          customer_reference?: string
          email?: string | null
          email_marketing_opt_in?: boolean | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          first_contact_date?: string
          first_lead_at?: string | null
          gst_number?: string | null
          guest_name?: string
          guest_type?: string | null
          id?: string
          internal_notes?: string | null
          last_stay_date?: string | null
          lead_count?: number
          lead_source?: string | null
          lost_reason?: string | null
          marketing_consent_source?: string | null
          marketing_consent_updated_at?: string | null
          next_action?: string | null
          next_followup_date?: string | null
          payment_status?: string | null
          phone?: string | null
          preferred_food?: string | null
          preferred_room?: string | null
          special_notes?: string | null
          state?: string | null
          status?: string
          tags?: string[]
          total_bookings?: number
          total_quotes?: number
          total_revenue?: number
          updated_at?: string
          user_id?: string
          whatsapp_marketing_opt_in?: boolean | null
        }
        Relationships: []
      }
      expense_types: {
        Row: {
          active: boolean
          created_at: string
          default_gst_rate: number
          default_itc_eligible: boolean
          id: string
          is_capex_default: boolean
          itr_head: string
          name: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          default_gst_rate?: number
          default_itc_eligible?: boolean
          id?: string
          is_capex_default?: boolean
          itr_head?: string
          name: string
          updated_at?: string
          user_id: string
        }
        Update: {
          active?: boolean
          created_at?: string
          default_gst_rate?: number
          default_itc_eligible?: boolean
          id?: string
          is_capex_default?: boolean
          itr_head?: string
          name?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      external_bookings: {
        Row: {
          booking_id: string | null
          created_at: string
          error_message: string | null
          external_ref: string
          id: string
          integration_id: string
          parsed: Json | null
          raw_payload: Json | null
          state: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          booking_id?: string | null
          created_at?: string
          error_message?: string | null
          external_ref: string
          id?: string
          integration_id: string
          parsed?: Json | null
          raw_payload?: Json | null
          state?: string
          updated_at?: string
        }
        Update: {
          booking_id?: string | null
          created_at?: string
          error_message?: string | null
          external_ref?: string
          id?: string
          integration_id?: string
          parsed?: Json | null
          raw_payload?: Json | null
          state?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "external_bookings_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "external_bookings_integration_id_fkey"
            columns: ["integration_id"]
            isOneToOne: false
            referencedRelation: "integrations"
            referencedColumns: ["id"]
          },
        ]
      }
      finance_expenses: {
        Row: {
          active: boolean
          attachment_path: string | null
          base_amount: number
          category_name: string
          cgst_amount: number
          created_at: string
          created_by: string | null
          description: string | null
          expense_date: string
          expense_type_id: string | null
          gst_rate_percent: number
          id: string
          igst_amount: number
          invoice_date: string | null
          invoice_number: string | null
          is_capex: boolean
          is_rcm: boolean
          itc_eligible: boolean
          itr_head: string
          notes: string | null
          payment_mode: string
          property_id: string
          sgst_amount: number
          source_cash_tx_id: string | null
          supply_type: string
          tds_amount: number
          total_amount: number
          updated_at: string
          updated_by: string | null
          vendor_gstin: string | null
          vendor_id: string | null
          vendor_name: string | null
          vendor_state_code: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          attachment_path?: string | null
          base_amount?: number
          category_name?: string
          cgst_amount?: number
          created_at?: string
          created_by?: string | null
          description?: string | null
          expense_date: string
          expense_type_id?: string | null
          gst_rate_percent?: number
          id?: string
          igst_amount?: number
          invoice_date?: string | null
          invoice_number?: string | null
          is_capex?: boolean
          is_rcm?: boolean
          itc_eligible?: boolean
          itr_head?: string
          notes?: string | null
          payment_mode?: string
          property_id?: string
          sgst_amount?: number
          source_cash_tx_id?: string | null
          supply_type?: string
          tds_amount?: number
          total_amount?: number
          updated_at?: string
          updated_by?: string | null
          vendor_gstin?: string | null
          vendor_id?: string | null
          vendor_name?: string | null
          vendor_state_code?: string | null
        }
        Update: {
          active?: boolean
          attachment_path?: string | null
          base_amount?: number
          category_name?: string
          cgst_amount?: number
          created_at?: string
          created_by?: string | null
          description?: string | null
          expense_date?: string
          expense_type_id?: string | null
          gst_rate_percent?: number
          id?: string
          igst_amount?: number
          invoice_date?: string | null
          invoice_number?: string | null
          is_capex?: boolean
          is_rcm?: boolean
          itc_eligible?: boolean
          itr_head?: string
          notes?: string | null
          payment_mode?: string
          property_id?: string
          sgst_amount?: number
          source_cash_tx_id?: string | null
          supply_type?: string
          tds_amount?: number
          total_amount?: number
          updated_at?: string
          updated_by?: string | null
          vendor_gstin?: string | null
          vendor_id?: string | null
          vendor_name?: string | null
          vendor_state_code?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "finance_expenses_expense_type_id_fkey"
            columns: ["expense_type_id"]
            isOneToOne: false
            referencedRelation: "expense_types"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_expenses_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_expenses_source_cash_tx_id_fkey"
            columns: ["source_cash_tx_id"]
            isOneToOne: true
            referencedRelation: "cash_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_expenses_vendor_id_fkey"
            columns: ["vendor_id"]
            isOneToOne: false
            referencedRelation: "vendors"
            referencedColumns: ["id"]
          },
        ]
      }
      followups: {
        Row: {
          completed: boolean
          completed_at: string | null
          created_at: string
          due_at: string
          id: string
          note: string | null
          property_id: string
          quote_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          completed?: boolean
          completed_at?: string | null
          created_at?: string
          due_at: string
          id?: string
          note?: string | null
          property_id: string
          quote_id: string
          user_id: string
        }
        Update: {
          completed?: boolean
          completed_at?: string | null
          created_at?: string
          due_at?: string
          id?: string
          note?: string | null
          property_id?: string
          quote_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "followups_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "followups_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      food_order_items: {
        Row: {
          category: string
          created_at: string
          dietary_type: string
          guest_line_total: number
          guest_unit_price: number
          id: string
          item_name: string
          kot_id: string
          menu_item_id: string | null
          notes: string | null
          order_id: string
          quantity: number
          vendor_line_total: number
          vendor_unit_price: number
        }
        ComputedFields: never
        Insert: {
          category?: string
          created_at?: string
          dietary_type?: string
          guest_line_total?: number
          guest_unit_price?: number
          id?: string
          item_name: string
          kot_id: string
          menu_item_id?: string | null
          notes?: string | null
          order_id: string
          quantity?: number
          vendor_line_total?: number
          vendor_unit_price?: number
        }
        Update: {
          category?: string
          created_at?: string
          dietary_type?: string
          guest_line_total?: number
          guest_unit_price?: number
          id?: string
          item_name?: string
          kot_id?: string
          menu_item_id?: string | null
          notes?: string | null
          order_id?: string
          quantity?: number
          vendor_line_total?: number
          vendor_unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "food_order_items_kot_id_fkey"
            columns: ["kot_id"]
            isOneToOne: false
            referencedRelation: "food_order_kots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "food_order_items_menu_item_id_fkey"
            columns: ["menu_item_id"]
            isOneToOne: false
            referencedRelation: "menu_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "food_order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "food_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      food_order_kots: {
        Row: {
          created_at: string
          guest_name: string
          guest_notified_preparing_at: string | null
          guest_notified_ready_at: string | null
          guest_phone: string | null
          guest_subtotal: number
          id: string
          kitchen_id: string
          kot_reference: string
          order_id: string
          order_notes: string | null
          order_reference: string
          property_id: string
          ready_at: string | null
          room_number: string | null
          sent_by_name: string | null
          sent_to_kitchen_at: string | null
          settlement_id: string | null
          status: string
          updated_at: string
          vendor_subtotal: number
          vendor_tax: number
          vendor_total: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          guest_name: string
          guest_notified_preparing_at?: string | null
          guest_notified_ready_at?: string | null
          guest_phone?: string | null
          guest_subtotal?: number
          id?: string
          kitchen_id: string
          kot_reference: string
          order_id: string
          order_notes?: string | null
          order_reference: string
          property_id?: string
          ready_at?: string | null
          room_number?: string | null
          sent_by_name?: string | null
          sent_to_kitchen_at?: string | null
          settlement_id?: string | null
          status?: string
          updated_at?: string
          vendor_subtotal?: number
          vendor_tax?: number
          vendor_total?: number
        }
        Update: {
          created_at?: string
          guest_name?: string
          guest_notified_preparing_at?: string | null
          guest_notified_ready_at?: string | null
          guest_phone?: string | null
          guest_subtotal?: number
          id?: string
          kitchen_id?: string
          kot_reference?: string
          order_id?: string
          order_notes?: string | null
          order_reference?: string
          property_id?: string
          ready_at?: string | null
          room_number?: string | null
          sent_by_name?: string | null
          sent_to_kitchen_at?: string | null
          settlement_id?: string | null
          status?: string
          updated_at?: string
          vendor_subtotal?: number
          vendor_tax?: number
          vendor_total?: number
        }
        Relationships: [
          {
            foreignKeyName: "food_order_kots_kitchen_id_fkey"
            columns: ["kitchen_id"]
            isOneToOne: false
            referencedRelation: "kitchens"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "food_order_kots_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "food_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "food_order_kots_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "food_order_kots_settlement_id_fkey"
            columns: ["settlement_id"]
            isOneToOne: false
            referencedRelation: "kitchen_vendor_settlements"
            referencedColumns: ["id"]
          },
        ]
      }
      food_orders: {
        Row: {
          booking_id: string | null
          cash_tx_id: string | null
          created_at: string
          delivered_at: string | null
          external_order_id: string | null
          folio_charge_id: string | null
          folio_posted_at: string | null
          guest_name: string
          id: string
          notes: string | null
          order_reference: string
          paid_direct: boolean
          payment_mode: string | null
          phone: string
          property_id: string
          room_number: string | null
          source: string
          status: string
          subtotal: number
          tax_rate: number
          taxes: number
          total: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          booking_id?: string | null
          cash_tx_id?: string | null
          created_at?: string
          delivered_at?: string | null
          external_order_id?: string | null
          folio_charge_id?: string | null
          folio_posted_at?: string | null
          guest_name: string
          id?: string
          notes?: string | null
          order_reference: string
          paid_direct?: boolean
          payment_mode?: string | null
          phone: string
          property_id?: string
          room_number?: string | null
          source?: string
          status?: string
          subtotal?: number
          tax_rate?: number
          taxes?: number
          total?: number
          updated_at?: string
        }
        Update: {
          booking_id?: string | null
          cash_tx_id?: string | null
          created_at?: string
          delivered_at?: string | null
          external_order_id?: string | null
          folio_charge_id?: string | null
          folio_posted_at?: string | null
          guest_name?: string
          id?: string
          notes?: string | null
          order_reference?: string
          paid_direct?: boolean
          payment_mode?: string | null
          phone?: string
          property_id?: string
          room_number?: string | null
          source?: string
          status?: string
          subtotal?: number
          tax_rate?: number
          taxes?: number
          total?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "food_orders_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "food_orders_cash_tx_id_fkey"
            columns: ["cash_tx_id"]
            isOneToOne: false
            referencedRelation: "cash_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "food_orders_folio_charge_id_fkey"
            columns: ["folio_charge_id"]
            isOneToOne: false
            referencedRelation: "booking_charges"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "food_orders_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      gst_filing_periods: {
        Row: {
          arn_number: string | null
          created_at: string
          filed_at: string | null
          filed_by: string | null
          gstin: string | null
          gstr2b_adjustment: number
          id: string
          itc_reversal: number
          notes: string | null
          ota_tcs_credit: number
          period_month: string
          property_id: string
          rcm_tax: number
          recognition_basis: string
          snapshot: Json | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          arn_number?: string | null
          created_at?: string
          filed_at?: string | null
          filed_by?: string | null
          gstin?: string | null
          gstr2b_adjustment?: number
          id?: string
          itc_reversal?: number
          notes?: string | null
          ota_tcs_credit?: number
          period_month: string
          property_id?: string
          rcm_tax?: number
          recognition_basis?: string
          snapshot?: Json | null
          status?: string
          updated_at?: string
        }
        Update: {
          arn_number?: string | null
          created_at?: string
          filed_at?: string | null
          filed_by?: string | null
          gstin?: string | null
          gstr2b_adjustment?: number
          id?: string
          itc_reversal?: number
          notes?: string | null
          ota_tcs_credit?: number
          period_month?: string
          property_id?: string
          rcm_tax?: number
          recognition_basis?: string
          snapshot?: Json | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "gst_filing_periods_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      guest_documents: {
        Row: {
          back_path: string | null
          booking_id: string | null
          created_at: string
          customer_id: string | null
          deleted_at: string | null
          deleted_by: string | null
          deleted_by_name: string | null
          doc_type: string
          expires_at: string | null
          front_path: string | null
          id: string
          notes: string | null
          selfie_path: string | null
          source: string | null
          updated_at: string
          uploaded_at: string
          uploaded_by: string | null
          uploaded_by_name: string | null
          user_id: string
          verified_at: string | null
          verified_by_name: string | null
        }
        ComputedFields: never
        Insert: {
          back_path?: string | null
          booking_id?: string | null
          created_at?: string
          customer_id?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          deleted_by_name?: string | null
          doc_type: string
          expires_at?: string | null
          front_path?: string | null
          id?: string
          notes?: string | null
          selfie_path?: string | null
          source?: string | null
          updated_at?: string
          uploaded_at?: string
          uploaded_by?: string | null
          uploaded_by_name?: string | null
          user_id?: string
          verified_at?: string | null
          verified_by_name?: string | null
        }
        Update: {
          back_path?: string | null
          booking_id?: string | null
          created_at?: string
          customer_id?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          deleted_by_name?: string | null
          doc_type?: string
          expires_at?: string | null
          front_path?: string | null
          id?: string
          notes?: string | null
          selfie_path?: string | null
          source?: string | null
          updated_at?: string
          uploaded_at?: string
          uploaded_by?: string | null
          uploaded_by_name?: string | null
          user_id?: string
          verified_at?: string | null
          verified_by_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "guest_documents_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "guest_documents_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      guest_reviews: {
        Row: {
          booking_id: string
          comment: string | null
          created_at: string
          customer_id: string | null
          feedback_additional_comments: string | null
          feedback_what_went_wrong: string | null
          guest_name: string | null
          id: string
          is_public: boolean
          moderated_at: string | null
          rating: number
          routed_to_external: boolean
          source: string | null
          updated_at: string
          would_recommend: boolean | null
        }
        ComputedFields: never
        Insert: {
          booking_id: string
          comment?: string | null
          created_at?: string
          customer_id?: string | null
          feedback_additional_comments?: string | null
          feedback_what_went_wrong?: string | null
          guest_name?: string | null
          id?: string
          is_public?: boolean
          moderated_at?: string | null
          rating: number
          routed_to_external?: boolean
          source?: string | null
          updated_at?: string
          would_recommend?: boolean | null
        }
        Update: {
          booking_id?: string
          comment?: string | null
          created_at?: string
          customer_id?: string | null
          feedback_additional_comments?: string | null
          feedback_what_went_wrong?: string | null
          guest_name?: string | null
          id?: string
          is_public?: boolean
          moderated_at?: string | null
          rating?: number
          routed_to_external?: boolean
          source?: string | null
          updated_at?: string
          would_recommend?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "guest_reviews_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "guest_reviews_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      hk_issue_types: {
        Row: {
          active: boolean
          created_at: string
          default_complaint_category_id: string | null
          id: string
          label: string
          property_id: string
          sort_order: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          default_complaint_category_id?: string | null
          id?: string
          label: string
          property_id: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          default_complaint_category_id?: string | null
          id?: string
          label?: string
          property_id?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "hk_issue_types_default_complaint_category_id_fkey"
            columns: ["default_complaint_category_id"]
            isOneToOne: false
            referencedRelation: "complaint_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hk_issue_types_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      hk_restock_requests: {
        Row: {
          created_at: string
          fulfilled_at: string | null
          fulfilled_by_name: string | null
          id: string
          item_name: string
          notes: string | null
          priority: string
          property_id: string
          quantity: number
          request_source: string
          requested_by_name: string | null
          requested_by_user_id: string | null
          room_id: string | null
          sla_due_at: string | null
          sla_minutes: number | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          fulfilled_at?: string | null
          fulfilled_by_name?: string | null
          id?: string
          item_name: string
          notes?: string | null
          priority?: string
          property_id: string
          quantity?: number
          request_source?: string
          requested_by_name?: string | null
          requested_by_user_id?: string | null
          room_id?: string | null
          sla_due_at?: string | null
          sla_minutes?: number | null
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          fulfilled_at?: string | null
          fulfilled_by_name?: string | null
          id?: string
          item_name?: string
          notes?: string | null
          priority?: string
          property_id?: string
          quantity?: number
          request_source?: string
          requested_by_name?: string | null
          requested_by_user_id?: string | null
          room_id?: string | null
          sla_due_at?: string | null
          sla_minutes?: number | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "hk_restock_requests_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hk_restock_requests_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      housekeeping_room_assignments: {
        Row: {
          assigned_at: string
          assigned_by: string | null
          id: string
          room_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          assigned_at?: string
          assigned_by?: string | null
          id?: string
          room_id: string
          user_id: string
        }
        Update: {
          assigned_at?: string
          assigned_by?: string | null
          id?: string
          room_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "housekeeping_room_assignments_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "housekeeping_room_assignments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      housekeeping_room_exceptions: {
        Row: {
          business_date: string
          created_at: string
          notes: string | null
          reason: Database["public"]["Enums"]["hk_exception_reason"]
          room_id: string
          set_by_name: string | null
          set_by_user_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          business_date: string
          created_at?: string
          notes?: string | null
          reason: Database["public"]["Enums"]["hk_exception_reason"]
          room_id: string
          set_by_name?: string | null
          set_by_user_id?: string | null
          updated_at?: string
        }
        Update: {
          business_date?: string
          created_at?: string
          notes?: string | null
          reason?: Database["public"]["Enums"]["hk_exception_reason"]
          room_id?: string
          set_by_name?: string | null
          set_by_user_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "housekeeping_room_exceptions_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      housekeeping_tasks: {
        Row: {
          booking_id: string | null
          business_date: string
          consumables_snapshot: NonNullable<Json>
          correlation_id: string | null
          created_at: string
          finished_at: string | null
          id: string
          inspected_at: string | null
          inspected_by_name: string | null
          inspected_by_user_id: string | null
          inspection_notes: string | null
          inspection_status: string | null
          issues_snapshot: NonNullable<Json>
          linen_snapshot: NonNullable<Json>
          manual_reason: string | null
          origin: string
          performed_by_name: string | null
          performed_by_user_id: string | null
          recorded_by_name: string | null
          recorded_by_user_id: string | null
          remarks: string | null
          request_source: string
          room_id: string
          skipped_reason: string | null
          sla_due_at: string | null
          sla_minutes: number | null
          started_at: string | null
          state: Database["public"]["Enums"]["housekeeping_task_state"]
          type: Database["public"]["Enums"]["housekeeping_task_type"]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          booking_id?: string | null
          business_date: string
          consumables_snapshot?: NonNullable<Json>
          correlation_id?: string | null
          created_at?: string
          finished_at?: string | null
          id?: string
          inspected_at?: string | null
          inspected_by_name?: string | null
          inspected_by_user_id?: string | null
          inspection_notes?: string | null
          inspection_status?: string | null
          issues_snapshot?: NonNullable<Json>
          linen_snapshot?: NonNullable<Json>
          manual_reason?: string | null
          origin?: string
          performed_by_name?: string | null
          performed_by_user_id?: string | null
          recorded_by_name?: string | null
          recorded_by_user_id?: string | null
          remarks?: string | null
          request_source?: string
          room_id: string
          skipped_reason?: string | null
          sla_due_at?: string | null
          sla_minutes?: number | null
          started_at?: string | null
          state?: Database["public"]["Enums"]["housekeeping_task_state"]
          type: Database["public"]["Enums"]["housekeeping_task_type"]
          updated_at?: string
        }
        Update: {
          booking_id?: string | null
          business_date?: string
          consumables_snapshot?: NonNullable<Json>
          correlation_id?: string | null
          created_at?: string
          finished_at?: string | null
          id?: string
          inspected_at?: string | null
          inspected_by_name?: string | null
          inspected_by_user_id?: string | null
          inspection_notes?: string | null
          inspection_status?: string | null
          issues_snapshot?: NonNullable<Json>
          linen_snapshot?: NonNullable<Json>
          manual_reason?: string | null
          origin?: string
          performed_by_name?: string | null
          performed_by_user_id?: string | null
          recorded_by_name?: string | null
          recorded_by_user_id?: string | null
          remarks?: string | null
          request_source?: string
          room_id?: string
          skipped_reason?: string | null
          sla_due_at?: string | null
          sla_minutes?: number | null
          started_at?: string | null
          state?: Database["public"]["Enums"]["housekeeping_task_state"]
          type?: Database["public"]["Enums"]["housekeeping_task_type"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "housekeeping_tasks_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "housekeeping_tasks_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      integration_processed_messages: {
        Row: {
          external_ref: string | null
          integration_id: string
          message_id: string
          outcome: string | null
          processed_at: string
        }
        ComputedFields: never
        Insert: {
          external_ref?: string | null
          integration_id: string
          message_id: string
          outcome?: string | null
          processed_at?: string
        }
        Update: {
          external_ref?: string | null
          integration_id?: string
          message_id?: string
          outcome?: string | null
          processed_at?: string
        }
        Relationships: []
      }
      integration_runs: {
        Row: {
          created_count: number
          finished_at: string | null
          id: string
          integration_id: string
          message: string | null
          payload_excerpt: string | null
          started_at: string
          status: string
          updated_count: number
        }
        ComputedFields: never
        Insert: {
          created_count?: number
          finished_at?: string | null
          id?: string
          integration_id: string
          message?: string | null
          payload_excerpt?: string | null
          started_at?: string
          status?: string
          updated_count?: number
        }
        Update: {
          created_count?: number
          finished_at?: string | null
          id?: string
          integration_id?: string
          message?: string | null
          payload_excerpt?: string | null
          started_at?: string
          status?: string
          updated_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "integration_runs_integration_id_fkey"
            columns: ["integration_id"]
            isOneToOne: false
            referencedRelation: "integrations"
            referencedColumns: ["id"]
          },
        ]
      }
      integrations: {
        Row: {
          bookings_imported: number
          config: NonNullable<Json>
          created_at: string
          id: string
          last_sync_at: string | null
          last_sync_message: string | null
          last_sync_status: string | null
          name: string
          provider: string
          status: string
          type: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          bookings_imported?: number
          config?: NonNullable<Json>
          created_at?: string
          id?: string
          last_sync_at?: string | null
          last_sync_message?: string | null
          last_sync_status?: string | null
          name: string
          provider: string
          status?: string
          type: string
          updated_at?: string
        }
        Update: {
          bookings_imported?: number
          config?: NonNullable<Json>
          created_at?: string
          id?: string
          last_sync_at?: string | null
          last_sync_message?: string | null
          last_sync_status?: string | null
          name?: string
          provider?: string
          status?: string
          type?: string
          updated_at?: string
        }
        Relationships: []
      }
      internal_dispatch_config: {
        Row: {
          key: string
          updated_at: string
          value: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          key: string
          updated_at?: string
          value: NonNullable<Json>
        }
        Update: {
          key?: string
          updated_at?: string
          value?: NonNullable<Json>
        }
        Relationships: []
      }
      inventory_items: {
        Row: {
          active: boolean
          auto_consume_catalog_key: string | null
          category_value: string | null
          created_at: string
          current_stock: number
          hk_default_qty: number
          housekeeping_per_room: number | null
          id: string
          minimum_stock: number
          name: string
          photo_path: string | null
          preferred_vendor_id: string | null
          property_id: string
          show_in_housekeeping: boolean
          unit: string
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          auto_consume_catalog_key?: string | null
          category_value?: string | null
          created_at?: string
          current_stock?: number
          hk_default_qty?: number
          housekeeping_per_room?: number | null
          id?: string
          minimum_stock?: number
          name: string
          photo_path?: string | null
          preferred_vendor_id?: string | null
          property_id?: string
          show_in_housekeeping?: boolean
          unit?: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          active?: boolean
          auto_consume_catalog_key?: string | null
          category_value?: string | null
          created_at?: string
          current_stock?: number
          hk_default_qty?: number
          housekeeping_per_room?: number | null
          id?: string
          minimum_stock?: number
          name?: string
          photo_path?: string | null
          preferred_vendor_id?: string | null
          property_id?: string
          show_in_housekeeping?: boolean
          unit?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "inventory_items_preferred_vendor_id_fkey"
            columns: ["preferred_vendor_id"]
            isOneToOne: false
            referencedRelation: "vendors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_items_property_catalog_key_fkey"
            columns: ["property_id", "auto_consume_catalog_key"]
            isOneToOne: false
            referencedRelation: "charge_catalog"
            referencedColumns: ["property_id", "key"]
          },
          {
            foreignKeyName: "inventory_items_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_movements: {
        Row: {
          actor_id: string | null
          actor_name: string | null
          actor_role: string | null
          batch_id: string | null
          correlation_id: string | null
          created_at: string
          delta: number
          id: string
          item_id: string
          notes: string | null
          occurred_at: string
          property_id: string
          reason: Database["public"]["Enums"]["inventory_movement_reason"]
          source_id: string | null
          source_type: string | null
          unit_cost: number | null
          user_id: string | null
          vendor_id: string | null
        }
        ComputedFields: never
        Insert: {
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          batch_id?: string | null
          correlation_id?: string | null
          created_at?: string
          delta: number
          id?: string
          item_id: string
          notes?: string | null
          occurred_at?: string
          property_id?: string
          reason: Database["public"]["Enums"]["inventory_movement_reason"]
          source_id?: string | null
          source_type?: string | null
          unit_cost?: number | null
          user_id?: string | null
          vendor_id?: string | null
        }
        Update: {
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          batch_id?: string | null
          correlation_id?: string | null
          created_at?: string
          delta?: number
          id?: string
          item_id?: string
          notes?: string | null
          occurred_at?: string
          property_id?: string
          reason?: Database["public"]["Enums"]["inventory_movement_reason"]
          source_id?: string | null
          source_type?: string | null
          unit_cost?: number | null
          user_id?: string | null
          vendor_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "inventory_movements_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "inventory_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_movements_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_movements_vendor_id_fkey"
            columns: ["vendor_id"]
            isOneToOne: false
            referencedRelation: "vendors"
            referencedColumns: ["id"]
          },
        ]
      }
      kiosk_face_attestations: {
        Row: {
          caller_user_id: string
          consumed_at: string | null
          created_at: string
          expires_at: string
          face_distance: number
          id: string
          property_id: string
          staff_id: string
        }
        ComputedFields: never
        Insert: {
          caller_user_id: string
          consumed_at?: string | null
          created_at?: string
          expires_at: string
          face_distance: number
          id?: string
          property_id: string
          staff_id: string
        }
        Update: {
          caller_user_id?: string
          consumed_at?: string | null
          created_at?: string
          expires_at?: string
          face_distance?: number
          id?: string
          property_id?: string
          staff_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "kiosk_face_attestations_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kiosk_face_attestations_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      kitchen_vendor_settlements: {
        Row: {
          amount_paid: number
          cash_tx_id: string | null
          created_at: string
          created_by: string | null
          finance_expense_id: string | null
          gross_guest_sales: number
          hotel_margin_earned: number
          id: string
          kitchen_id: string
          kot_count: number
          notes: string | null
          payment_reference: string | null
          period_from: string | null
          period_to: string | null
          property_id: string
          staff_id: string | null
          staff_name: string | null
          vendor_payable_amount: number
        }
        ComputedFields: never
        Insert: {
          amount_paid: number
          cash_tx_id?: string | null
          created_at?: string
          created_by?: string | null
          finance_expense_id?: string | null
          gross_guest_sales?: number
          hotel_margin_earned?: number
          id?: string
          kitchen_id: string
          kot_count?: number
          notes?: string | null
          payment_reference?: string | null
          period_from?: string | null
          period_to?: string | null
          property_id?: string
          staff_id?: string | null
          staff_name?: string | null
          vendor_payable_amount?: number
        }
        Update: {
          amount_paid?: number
          cash_tx_id?: string | null
          created_at?: string
          created_by?: string | null
          finance_expense_id?: string | null
          gross_guest_sales?: number
          hotel_margin_earned?: number
          id?: string
          kitchen_id?: string
          kot_count?: number
          notes?: string | null
          payment_reference?: string | null
          period_from?: string | null
          period_to?: string | null
          property_id?: string
          staff_id?: string | null
          staff_name?: string | null
          vendor_payable_amount?: number
        }
        Relationships: [
          {
            foreignKeyName: "kitchen_vendor_settlements_cash_tx_id_fkey"
            columns: ["cash_tx_id"]
            isOneToOne: false
            referencedRelation: "cash_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kitchen_vendor_settlements_finance_expense_id_fkey"
            columns: ["finance_expense_id"]
            isOneToOne: false
            referencedRelation: "finance_expenses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kitchen_vendor_settlements_kitchen_id_fkey"
            columns: ["kitchen_id"]
            isOneToOne: false
            referencedRelation: "kitchens"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kitchen_vendor_settlements_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kitchen_vendor_settlements_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      kitchens: {
        Row: {
          active: boolean
          created_at: string
          default_margin_percent: number
          default_meal_section: string | null
          id: string
          kitchen_type: string
          name: string
          property_id: string
          service_hours: Json | null
          updated_at: string
          vendor_tax_included: boolean
          vendor_tax_percent: number
          whatsapp_phone: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          default_margin_percent?: number
          default_meal_section?: string | null
          id?: string
          kitchen_type?: string
          name: string
          property_id?: string
          service_hours?: Json | null
          updated_at?: string
          vendor_tax_included?: boolean
          vendor_tax_percent?: number
          whatsapp_phone?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          default_margin_percent?: number
          default_meal_section?: string | null
          id?: string
          kitchen_type?: string
          name?: string
          property_id?: string
          service_hours?: Json | null
          updated_at?: string
          vendor_tax_included?: boolean
          vendor_tax_percent?: number
          whatsapp_phone?: string
        }
        Relationships: [
          {
            foreignKeyName: "kitchens_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      laundry_batch_lines: {
        Row: {
          batch_id: string
          created_at: string
          id: string
          linen_name_at_time: string
          linen_type_id: string
          qty_damaged: number
          qty_heos_queue: number
          qty_in_house: number | null
          qty_lost: number
          qty_returned_ok: number
          qty_sent: number
          qty_short: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          batch_id: string
          created_at?: string
          id?: string
          linen_name_at_time: string
          linen_type_id: string
          qty_damaged?: number
          qty_heos_queue: number
          qty_in_house?: never
          qty_lost?: number
          qty_returned_ok?: number
          qty_sent: number
          qty_short?: number
          updated_at?: string
        }
        Update: {
          batch_id?: string
          created_at?: string
          id?: string
          linen_name_at_time?: string
          linen_type_id?: string
          qty_damaged?: number
          qty_heos_queue?: number
          qty_in_house?: never
          qty_lost?: number
          qty_returned_ok?: number
          qty_sent?: number
          qty_short?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "laundry_batch_lines_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "laundry_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "laundry_batch_lines_linen_type_id_fkey"
            columns: ["linen_type_id"]
            isOneToOne: false
            referencedRelation: "linen_types"
            referencedColumns: ["id"]
          },
        ]
      }
      laundry_batches: {
        Row: {
          batch_number: string | null
          business_date: string
          cancelled_at: string | null
          cancelled_by_name: string | null
          cancelled_by_user_id: string | null
          correlation_id: string
          created_at: string
          id: string
          invoice_id: string | null
          pickup_photo_paths: string[]
          pickup_remarks: string | null
          pickup_slip_photo_path: string | null
          property_id: string
          return_photo_path: string | null
          return_photo_paths: string[]
          return_remarks: string | null
          returned_at: string | null
          returned_by_name: string | null
          returned_by_user_id: string | null
          sent_at: string
          sent_by_name: string | null
          sent_by_user_id: string | null
          state: Database["public"]["Enums"]["laundry_batch_state"]
          updated_at: string
          vendor_id: string
          vendor_name_at_time: string
          vendor_slip_number: string | null
        }
        ComputedFields: never
        Insert: {
          batch_number?: string | null
          business_date: string
          cancelled_at?: string | null
          cancelled_by_name?: string | null
          cancelled_by_user_id?: string | null
          correlation_id?: string
          created_at?: string
          id?: string
          invoice_id?: string | null
          pickup_photo_paths?: string[]
          pickup_remarks?: string | null
          pickup_slip_photo_path?: string | null
          property_id?: string
          return_photo_path?: string | null
          return_photo_paths?: string[]
          return_remarks?: string | null
          returned_at?: string | null
          returned_by_name?: string | null
          returned_by_user_id?: string | null
          sent_at?: string
          sent_by_name?: string | null
          sent_by_user_id?: string | null
          state?: Database["public"]["Enums"]["laundry_batch_state"]
          updated_at?: string
          vendor_id: string
          vendor_name_at_time: string
          vendor_slip_number?: string | null
        }
        Update: {
          batch_number?: string | null
          business_date?: string
          cancelled_at?: string | null
          cancelled_by_name?: string | null
          cancelled_by_user_id?: string | null
          correlation_id?: string
          created_at?: string
          id?: string
          invoice_id?: string | null
          pickup_photo_paths?: string[]
          pickup_remarks?: string | null
          pickup_slip_photo_path?: string | null
          property_id?: string
          return_photo_path?: string | null
          return_photo_paths?: string[]
          return_remarks?: string | null
          returned_at?: string | null
          returned_by_name?: string | null
          returned_by_user_id?: string | null
          sent_at?: string
          sent_by_name?: string | null
          sent_by_user_id?: string | null
          state?: Database["public"]["Enums"]["laundry_batch_state"]
          updated_at?: string
          vendor_id?: string
          vendor_name_at_time?: string
          vendor_slip_number?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "laundry_batches_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "laundry_batches_vendor_id_fkey"
            columns: ["vendor_id"]
            isOneToOne: false
            referencedRelation: "vendors"
            referencedColumns: ["id"]
          },
        ]
      }
      laundry_queue: {
        Row: {
          actor_id: string | null
          actor_name: string | null
          batch_id: string | null
          booking_id: string | null
          business_date: string
          created_at: string
          id: string
          linen_name_at_time: string | null
          linen_type_id: string
          processing_method: string | null
          qty: number
          room_id: string
          source_task_id: string | null
          state: Database["public"]["Enums"]["laundry_queue_state"]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          actor_id?: string | null
          actor_name?: string | null
          batch_id?: string | null
          booking_id?: string | null
          business_date: string
          created_at?: string
          id?: string
          linen_name_at_time?: string | null
          linen_type_id: string
          processing_method?: string | null
          qty?: number
          room_id: string
          source_task_id?: string | null
          state?: Database["public"]["Enums"]["laundry_queue_state"]
          updated_at?: string
        }
        Update: {
          actor_id?: string | null
          actor_name?: string | null
          batch_id?: string | null
          booking_id?: string | null
          business_date?: string
          created_at?: string
          id?: string
          linen_name_at_time?: string | null
          linen_type_id?: string
          processing_method?: string | null
          qty?: number
          room_id?: string
          source_task_id?: string | null
          state?: Database["public"]["Enums"]["laundry_queue_state"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "laundry_queue_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "laundry_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "laundry_queue_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "laundry_queue_linen_type_id_fkey"
            columns: ["linen_type_id"]
            isOneToOne: false
            referencedRelation: "linen_types"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "laundry_queue_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "laundry_queue_source_task_id_fkey"
            columns: ["source_task_id"]
            isOneToOne: false
            referencedRelation: "housekeeping_tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      lead_activities: {
        Row: {
          action: string
          actor_id: string | null
          actor_name: string | null
          actor_role: string | null
          created_at: string
          field: string | null
          id: string
          lead_id: string
          new_value: string | null
          old_value: string | null
          summary: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          created_at?: string
          field?: string | null
          id?: string
          lead_id: string
          new_value?: string | null
          old_value?: string | null
          summary?: string | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          created_at?: string
          field?: string | null
          id?: string
          lead_id?: string
          new_value?: string | null
          old_value?: string | null
          summary?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "lead_activities_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
        ]
      }
      leads: {
        Row: {
          abandoned_at: string | null
          adults: number | null
          attribution: Json | null
          attribution_captured_at: string | null
          booking_id: string | null
          check_in: string | null
          check_out: string | null
          children: number | null
          converted_at: string | null
          created_at: string
          customer_id: string | null
          email: string | null
          estimated_total: number | null
          guest_name: string
          id: string
          last_activity_at: string
          lost_at: string | null
          lost_reason: string | null
          notes: string | null
          phone: string
          property_id: string
          room_type_id: string | null
          room_type_name: string | null
          rooms: number | null
          source_channel: string
          status: Database["public"]["Enums"]["lead_status"]
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          abandoned_at?: string | null
          adults?: number | null
          attribution?: Json | null
          attribution_captured_at?: string | null
          booking_id?: string | null
          check_in?: string | null
          check_out?: string | null
          children?: number | null
          converted_at?: string | null
          created_at?: string
          customer_id?: string | null
          email?: string | null
          estimated_total?: number | null
          guest_name: string
          id?: string
          last_activity_at?: string
          lost_at?: string | null
          lost_reason?: string | null
          notes?: string | null
          phone: string
          property_id?: string
          room_type_id?: string | null
          room_type_name?: string | null
          rooms?: number | null
          source_channel?: string
          status?: Database["public"]["Enums"]["lead_status"]
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          abandoned_at?: string | null
          adults?: number | null
          attribution?: Json | null
          attribution_captured_at?: string | null
          booking_id?: string | null
          check_in?: string | null
          check_out?: string | null
          children?: number | null
          converted_at?: string | null
          created_at?: string
          customer_id?: string | null
          email?: string | null
          estimated_total?: number | null
          guest_name?: string
          id?: string
          last_activity_at?: string
          lost_at?: string | null
          lost_reason?: string | null
          notes?: string | null
          phone?: string
          property_id?: string
          room_type_id?: string | null
          room_type_name?: string | null
          rooms?: number | null
          source_channel?: string
          status?: Database["public"]["Enums"]["lead_status"]
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "leads_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leads_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leads_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      lifecycle_followup_events: {
        Row: {
          acted_at: string
          acted_by: string | null
          entity_key: string
          id: string
          note: string | null
          property_id: string
          stage: string
          status: string
        }
        ComputedFields: never
        Insert: {
          acted_at?: string
          acted_by?: string | null
          entity_key: string
          id?: string
          note?: string | null
          property_id: string
          stage: string
          status: string
        }
        Update: {
          acted_at?: string
          acted_by?: string | null
          entity_key?: string
          id?: string
          note?: string | null
          property_id?: string
          stage?: string
          status?: string
        }
        Relationships: []
      }
      linen_types: {
        Row: {
          active: boolean
          created_at: string
          default_qty: number
          id: string
          name: string
          property_id: string
          sort_order: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          default_qty?: number
          id?: string
          name: string
          property_id: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          default_qty?: number
          id?: string
          name?: string
          property_id?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "linen_types_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      lost_and_found_items: {
        Row: {
          booking_id: string | null
          category: string
          claimed_at: string | null
          claimed_by_name: string | null
          created_at: string
          found_at: string
          found_by_name: string | null
          found_by_staff_id: string | null
          found_location: string | null
          id: string
          item_description: string
          notes: string | null
          photo_path: string | null
          property_id: string
          room_id: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          booking_id?: string | null
          category?: string
          claimed_at?: string | null
          claimed_by_name?: string | null
          created_at?: string
          found_at?: string
          found_by_name?: string | null
          found_by_staff_id?: string | null
          found_location?: string | null
          id?: string
          item_description: string
          notes?: string | null
          photo_path?: string | null
          property_id: string
          room_id?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          booking_id?: string | null
          category?: string
          claimed_at?: string | null
          claimed_by_name?: string | null
          created_at?: string
          found_at?: string
          found_by_name?: string | null
          found_by_staff_id?: string | null
          found_location?: string | null
          id?: string
          item_description?: string
          notes?: string | null
          photo_path?: string | null
          property_id?: string
          room_id?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "lost_and_found_items_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lost_and_found_items_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lost_and_found_items_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      master_data: {
        Row: {
          active: boolean
          allowed_roles: string[] | null
          allowed_user_emails: string[] | null
          category: string
          created_at: string
          id: string
          label: string
          property_id: string
          sort_order: number
          updated_at: string
          value: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          allowed_roles?: string[] | null
          allowed_user_emails?: string[] | null
          category: string
          created_at?: string
          id?: string
          label: string
          property_id: string
          sort_order?: number
          updated_at?: string
          value: string
        }
        Update: {
          active?: boolean
          allowed_roles?: string[] | null
          allowed_user_emails?: string[] | null
          category?: string
          created_at?: string
          id?: string
          label?: string
          property_id?: string
          sort_order?: number
          updated_at?: string
          value?: string
        }
        Relationships: [
          {
            foreignKeyName: "master_data_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      menu_items: {
        Row: {
          category: string
          created_at: string
          description: string
          dietary_type: string
          guest_price: number | null
          id: string
          image_url: string
          in_stock: boolean
          kitchen_id: string
          meal_section: string | null
          name: string
          pricing_status: string
          property_id: string
          sort_order: number
          updated_at: string
          vendor_price: number
        }
        ComputedFields: never
        Insert: {
          category: string
          created_at?: string
          description?: string
          dietary_type?: string
          guest_price?: number | null
          id?: string
          image_url?: string
          in_stock?: boolean
          kitchen_id: string
          meal_section?: string | null
          name: string
          pricing_status?: string
          property_id?: string
          sort_order?: number
          updated_at?: string
          vendor_price?: number
        }
        Update: {
          category?: string
          created_at?: string
          description?: string
          dietary_type?: string
          guest_price?: number | null
          id?: string
          image_url?: string
          in_stock?: boolean
          kitchen_id?: string
          meal_section?: string | null
          name?: string
          pricing_status?: string
          property_id?: string
          sort_order?: number
          updated_at?: string
          vendor_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "menu_items_kitchen_id_fkey"
            columns: ["kitchen_id"]
            isOneToOne: false
            referencedRelation: "kitchens"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "menu_items_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      night_audit_decisions: {
        Row: {
          action: string
          actor_id: string | null
          actor_name: string | null
          actor_role: string | null
          after_status: string | null
          before_status: string | null
          booking_id: string | null
          business_date: string
          created_at: string
          id: string
          payload: NonNullable<Json>
          reason: string | null
          session_id: string
          step: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          after_status?: string | null
          before_status?: string | null
          booking_id?: string | null
          business_date: string
          created_at?: string
          id?: string
          payload?: NonNullable<Json>
          reason?: string | null
          session_id: string
          step: string
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_name?: string | null
          actor_role?: string | null
          after_status?: string | null
          before_status?: string | null
          booking_id?: string | null
          business_date?: string
          created_at?: string
          id?: string
          payload?: NonNullable<Json>
          reason?: string | null
          session_id?: string
          step?: string
        }
        Relationships: [
          {
            foreignKeyName: "night_audit_decisions_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "night_audit_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      night_audit_runs: {
        Row: {
          actor_name: string | null
          created_at: string
          id: string
          mode: string
          new_business_date: string
          notes: string | null
          pending_check_ins_resolved: number
          pending_check_outs_resolved: number
          previous_business_date: string | null
          property_id: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          actor_name?: string | null
          created_at?: string
          id?: string
          mode?: string
          new_business_date: string
          notes?: string | null
          pending_check_ins_resolved?: number
          pending_check_outs_resolved?: number
          previous_business_date?: string | null
          property_id?: string
          user_id?: string | null
        }
        Update: {
          actor_name?: string | null
          created_at?: string
          id?: string
          mode?: string
          new_business_date?: string
          notes?: string | null
          pending_check_ins_resolved?: number
          pending_check_outs_resolved?: number
          previous_business_date?: string | null
          property_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "night_audit_runs_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      night_audit_sessions: {
        Row: {
          business_date: string
          closed_at: string | null
          closed_by_id: string | null
          closed_by_name: string | null
          created_at: string
          eod_html: string | null
          id: string
          opened_at: string
          opened_by_id: string | null
          opened_by_name: string | null
          property_id: string
          reopen_reason: string | null
          status: string
          totals: NonNullable<Json>
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          business_date: string
          closed_at?: string | null
          closed_by_id?: string | null
          closed_by_name?: string | null
          created_at?: string
          eod_html?: string | null
          id?: string
          opened_at?: string
          opened_by_id?: string | null
          opened_by_name?: string | null
          property_id?: string
          reopen_reason?: string | null
          status?: string
          totals?: NonNullable<Json>
          updated_at?: string
        }
        Update: {
          business_date?: string
          closed_at?: string | null
          closed_by_id?: string | null
          closed_by_name?: string | null
          created_at?: string
          eod_html?: string | null
          id?: string
          opened_at?: string
          opened_by_id?: string | null
          opened_by_name?: string | null
          property_id?: string
          reopen_reason?: string | null
          status?: string
          totals?: NonNullable<Json>
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "night_audit_sessions_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      notifications: {
        Row: {
          audience_role: string | null
          body: string
          created_at: string
          entity_id: string | null
          entity_reference: string | null
          entity_type: string | null
          id: string
          metadata: NonNullable<Json>
          priority: string
          property_id: string
          read_at: string | null
          status: string
          title: string
          type: string
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          audience_role?: string | null
          body: string
          created_at?: string
          entity_id?: string | null
          entity_reference?: string | null
          entity_type?: string | null
          id?: string
          metadata?: NonNullable<Json>
          priority?: string
          property_id?: string
          read_at?: string | null
          status?: string
          title: string
          type: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          audience_role?: string | null
          body?: string
          created_at?: string
          entity_id?: string | null
          entity_reference?: string | null
          entity_type?: string | null
          id?: string
          metadata?: NonNullable<Json>
          priority?: string
          property_id?: string
          read_at?: string | null
          status?: string
          title?: string
          type?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "notifications_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      outbound_automation_logs: {
        Row: {
          booking_id: string | null
          channel: string
          created_at: string
          customer_id: string | null
          entity_key: string
          error_message: string | null
          id: string
          property_id: string
          provider: string | null
          provider_message_id: string | null
          recipient: string
          sent_at: string | null
          stage: string
          status: string
        }
        ComputedFields: never
        Insert: {
          booking_id?: string | null
          channel: string
          created_at?: string
          customer_id?: string | null
          entity_key: string
          error_message?: string | null
          id?: string
          property_id: string
          provider?: string | null
          provider_message_id?: string | null
          recipient: string
          sent_at?: string | null
          stage: string
          status: string
        }
        Update: {
          booking_id?: string | null
          channel?: string
          created_at?: string
          customer_id?: string | null
          entity_key?: string
          error_message?: string | null
          id?: string
          property_id?: string
          provider?: string | null
          provider_message_id?: string | null
          recipient?: string
          sent_at?: string | null
          stage?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "outbound_automation_logs_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "outbound_automation_logs_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_links: {
        Row: {
          amount: number
          booking_id: string | null
          created_at: string
          created_by: string | null
          expires_at: string | null
          guest_name: string
          id: string
          paid_at: string | null
          phone: string
          property_id: string
          purpose: string
          razorpay_link_id: string
          razorpay_payment_id: string | null
          short_url: string
          status: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          booking_id?: string | null
          created_at?: string
          created_by?: string | null
          expires_at?: string | null
          guest_name: string
          id?: string
          paid_at?: string | null
          phone: string
          property_id?: string
          purpose: string
          razorpay_link_id: string
          razorpay_payment_id?: string | null
          short_url: string
          status?: string
        }
        Update: {
          amount?: number
          booking_id?: string | null
          created_at?: string
          created_by?: string | null
          expires_at?: string | null
          guest_name?: string
          id?: string
          paid_at?: string | null
          phone?: string
          property_id?: string
          purpose?: string
          razorpay_link_id?: string
          razorpay_payment_id?: string | null
          short_url?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_links_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_month_locks: {
        Row: {
          created_at: string
          id: string
          locked_at: string
          locked_by: string | null
          locked_by_name: string | null
          month: string
          property_id: string
          reopen_reason: string | null
          reopened_at: string | null
          reopened_by: string | null
          reopened_by_name: string | null
          snapshot_totals: NonNullable<Json>
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          locked_at?: string
          locked_by?: string | null
          locked_by_name?: string | null
          month: string
          property_id: string
          reopen_reason?: string | null
          reopened_at?: string | null
          reopened_by?: string | null
          reopened_by_name?: string | null
          snapshot_totals?: NonNullable<Json>
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          locked_at?: string
          locked_by?: string | null
          locked_by_name?: string | null
          month?: string
          property_id?: string
          reopen_reason?: string | null
          reopened_at?: string | null
          reopened_by?: string | null
          reopened_by_name?: string | null
          snapshot_totals?: NonNullable<Json>
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payroll_month_locks_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      permissions: {
        Row: {
          created_at: string
          description: string | null
          id: string
          key: string
          label: string
          module: string
          sort_order: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          key: string
          label: string
          module: string
          sort_order?: number
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          key?: string
          label?: string
          module?: string
          sort_order?: number
        }
        Relationships: []
      }
      portal_lookup_rate_limits: {
        Row: {
          attempts: number
          client_key: string
          window_started_at: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          client_key: string
          window_started_at?: string
        }
        Update: {
          attempts?: number
          client_key?: string
          window_started_at?: string
        }
        Relationships: []
      }
      post_stay_followups: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          booking_id: string | null
          booking_reference: string
          created_at: string
          customer_id: string
          id: string
          message_text: string
          property_id: string
          sent_at: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          booking_id?: string | null
          booking_reference: string
          created_at?: string
          customer_id: string
          id?: string
          message_text: string
          property_id: string
          sent_at?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          booking_id?: string | null
          booking_reference?: string
          created_at?: string
          customer_id?: string
          id?: string
          message_text?: string
          property_id?: string
          sent_at?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "post_stay_followups_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "post_stay_followups_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          assigned_kitchen_id: string | null
          assigned_property_id: string | null
          created_at: string
          display_name: string | null
          email: string | null
          id: string
          username: string | null
        }
        ComputedFields: never
        Insert: {
          assigned_kitchen_id?: string | null
          assigned_property_id?: string | null
          created_at?: string
          display_name?: string | null
          email?: string | null
          id: string
          username?: string | null
        }
        Update: {
          assigned_kitchen_id?: string | null
          assigned_property_id?: string | null
          created_at?: string
          display_name?: string | null
          email?: string | null
          id?: string
          username?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_assigned_kitchen_id_fkey"
            columns: ["assigned_kitchen_id"]
            isOneToOne: false
            referencedRelation: "kitchens"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "profiles_assigned_property_id_fkey"
            columns: ["assigned_property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      promo_codes: {
        Row: {
          active: boolean
          applicable_room_types: string[] | null
          applies_to: string
          code: string
          created_at: string
          created_by: string | null
          description: string | null
          discount_type: string
          discount_value: number
          id: string
          max_uses: number | null
          min_nights: number | null
          season_label: string | null
          updated_at: string
          used_count: number
          valid_from: string | null
          valid_to: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          applicable_room_types?: string[] | null
          applies_to?: string
          code: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          discount_type: string
          discount_value: number
          id?: string
          max_uses?: number | null
          min_nights?: number | null
          season_label?: string | null
          updated_at?: string
          used_count?: number
          valid_from?: string | null
          valid_to?: string | null
        }
        Update: {
          active?: boolean
          applicable_room_types?: string[] | null
          applies_to?: string
          code?: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          discount_type?: string
          discount_value?: number
          id?: string
          max_uses?: number | null
          min_nights?: number | null
          season_label?: string | null
          updated_at?: string
          used_count?: number
          valid_from?: string | null
          valid_to?: string | null
        }
        Relationships: []
      }
      properties: {
        Row: {
          active: boolean
          address: string | null
          booking_prefix: string
          code: string
          created_at: string
          email: string | null
          gst_filing_frequency: string
          gst_recognition_basis: string
          gstin: string | null
          id: string
          invoice_prefix: string
          legal_name: string | null
          name: string
          pan: string | null
          phone: string | null
          state_code: string | null
          updated_at: string
          upi_payee_name: string | null
          upi_vpa: string | null
          website: string | null
          whatsapp_phone: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          address?: string | null
          booking_prefix?: string
          code: string
          created_at?: string
          email?: string | null
          gst_filing_frequency?: string
          gst_recognition_basis?: string
          gstin?: string | null
          id: string
          invoice_prefix?: string
          legal_name?: string | null
          name: string
          pan?: string | null
          phone?: string | null
          state_code?: string | null
          updated_at?: string
          upi_payee_name?: string | null
          upi_vpa?: string | null
          website?: string | null
          whatsapp_phone?: string | null
        }
        Update: {
          active?: boolean
          address?: string | null
          booking_prefix?: string
          code?: string
          created_at?: string
          email?: string | null
          gst_filing_frequency?: string
          gst_recognition_basis?: string
          gstin?: string | null
          id?: string
          invoice_prefix?: string
          legal_name?: string | null
          name?: string
          pan?: string | null
          phone?: string | null
          state_code?: string | null
          updated_at?: string
          upi_payee_name?: string | null
          upi_vpa?: string | null
          website?: string | null
          whatsapp_phone?: string | null
        }
        Relationships: []
      }
      push_subscriptions: {
        Row: {
          audience_role: string | null
          auth: string
          created_at: string
          endpoint: string
          id: string
          last_seen_at: string
          p256dh: string
          user_agent: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          audience_role?: string | null
          auth: string
          created_at?: string
          endpoint: string
          id?: string
          last_seen_at?: string
          p256dh: string
          user_agent?: string | null
          user_id?: string | null
        }
        Update: {
          audience_role?: string | null
          auth?: string
          created_at?: string
          endpoint?: string
          id?: string
          last_seen_at?: string
          p256dh?: string
          user_agent?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      quote_activities: {
        Row: {
          created_at: string
          description: string | null
          id: string
          quote_id: string
          type: Database["public"]["Enums"]["activity_type"]
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          quote_id: string
          type: Database["public"]["Enums"]["activity_type"]
          user_id?: string | null
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          quote_id?: string
          type?: Database["public"]["Enums"]["activity_type"]
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "quote_activities_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      quote_items: {
        Row: {
          adults: number
          breakfast_included: boolean
          check_in: string
          check_out: string
          children: number
          created_at: string
          drivers: number
          early_check_in: boolean
          early_check_in_slot: string | null
          extra_adults: number
          extra_bed: number
          id: string
          late_check_out: boolean
          late_check_out_slot: string | null
          nights: number | null
          notes: string | null
          pet_size: string
          position: number
          quote_id: string
          rate: number
          room_type: string
          rooms: number
          subtotal: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          adults?: number
          breakfast_included?: boolean
          check_in: string
          check_out: string
          children?: number
          created_at?: string
          drivers?: number
          early_check_in?: boolean
          early_check_in_slot?: string | null
          extra_adults?: number
          extra_bed?: number
          id?: string
          late_check_out?: boolean
          late_check_out_slot?: string | null
          nights?: never
          notes?: string | null
          pet_size?: string
          position?: number
          quote_id: string
          rate?: number
          room_type?: string
          rooms?: number
          subtotal?: number
          updated_at?: string
        }
        Update: {
          adults?: number
          breakfast_included?: boolean
          check_in?: string
          check_out?: string
          children?: number
          created_at?: string
          drivers?: number
          early_check_in?: boolean
          early_check_in_slot?: string | null
          extra_adults?: number
          extra_bed?: number
          id?: string
          late_check_out?: boolean
          late_check_out_slot?: string | null
          nights?: never
          notes?: string | null
          pet_size?: string
          position?: number
          quote_id?: string
          rate?: number
          room_type?: string
          rooms?: number
          subtotal?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "quote_items_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      quotes: {
        Row: {
          adults: number
          booking_probability: number
          breakfast_included: boolean
          check_in: string
          check_out: string
          children: number
          created_at: string
          customer_id: string | null
          discount: number
          drivers: number
          early_check_in: boolean
          early_check_in_slot: string | null
          email: string | null
          extra_adults: number
          extra_bed: number
          extra_breakfast_guests: number
          group_size: string | null
          guest_name: string
          guests: number
          id: string
          internal_notes: string | null
          late_check_out: boolean
          late_check_out_slot: string | null
          lead_source: string | null
          lost_reason: string | null
          nights: number
          payment_status: string
          pet_charges: boolean
          pet_size: string
          phone: string
          property_id: string
          reference_code: string
          room_rate: number
          room_type: string
          rooms: number
          special_requests: string | null
          status: Database["public"]["Enums"]["quote_status"]
          subtotal: number
          taxes: number
          taxes_included: boolean
          total: number
          total_override: number | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          adults?: number
          booking_probability?: number
          breakfast_included?: boolean
          check_in: string
          check_out: string
          children?: number
          created_at?: string
          customer_id?: string | null
          discount?: number
          drivers?: number
          early_check_in?: boolean
          early_check_in_slot?: string | null
          email?: string | null
          extra_adults?: number
          extra_bed?: number
          extra_breakfast_guests?: number
          group_size?: string | null
          guest_name: string
          guests?: number
          id?: string
          internal_notes?: string | null
          late_check_out?: boolean
          late_check_out_slot?: string | null
          lead_source?: string | null
          lost_reason?: string | null
          nights?: number
          payment_status?: string
          pet_charges?: boolean
          pet_size?: string
          phone: string
          property_id?: string
          reference_code: string
          room_rate?: number
          room_type: string
          rooms?: number
          special_requests?: string | null
          status?: Database["public"]["Enums"]["quote_status"]
          subtotal?: number
          taxes?: number
          taxes_included?: boolean
          total?: number
          total_override?: number | null
          updated_at?: string
          user_id: string
        }
        Update: {
          adults?: number
          booking_probability?: number
          breakfast_included?: boolean
          check_in?: string
          check_out?: string
          children?: number
          created_at?: string
          customer_id?: string | null
          discount?: number
          drivers?: number
          early_check_in?: boolean
          early_check_in_slot?: string | null
          email?: string | null
          extra_adults?: number
          extra_bed?: number
          extra_breakfast_guests?: number
          group_size?: string | null
          guest_name?: string
          guests?: number
          id?: string
          internal_notes?: string | null
          late_check_out?: boolean
          late_check_out_slot?: string | null
          lead_source?: string | null
          lost_reason?: string | null
          nights?: number
          payment_status?: string
          pet_charges?: boolean
          pet_size?: string
          phone?: string
          property_id?: string
          reference_code?: string
          room_rate?: number
          room_type?: string
          rooms?: number
          special_requests?: string | null
          status?: Database["public"]["Enums"]["quote_status"]
          subtotal?: number
          taxes?: number
          taxes_included?: boolean
          total?: number
          total_override?: number | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "quotes_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quotes_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      rate_overrides: {
        Row: {
          created_at: string
          created_by: string | null
          date: string
          id: string
          note: string | null
          property_id: string
          rate: number
          room_type: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          date: string
          id?: string
          note?: string | null
          property_id?: string
          rate: number
          room_type: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          date?: string
          id?: string
          note?: string | null
          property_id?: string
          rate?: number
          room_type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "rate_overrides_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      razorpay_orders: {
        Row: {
          amount_paise: number
          booking_id: string
          captured_at: string | null
          created_at: string
          currency: string
          id: string
          intent: string
          notes: Json | null
          order_id: string
          receipt: string | null
          status: string
          token: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_paise: number
          booking_id: string
          captured_at?: string | null
          created_at?: string
          currency?: string
          id?: string
          intent: string
          notes?: Json | null
          order_id: string
          receipt?: string | null
          status?: string
          token: string
          updated_at?: string
        }
        Update: {
          amount_paise?: number
          booking_id?: string
          captured_at?: string | null
          created_at?: string
          currency?: string
          id?: string
          intent?: string
          notes?: Json | null
          order_id?: string
          receipt?: string | null
          status?: string
          token?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "razorpay_orders_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
        ]
      }
      razorpay_webhook_events: {
        Row: {
          event_id: string
          event_type: string
          id: string
          payload: NonNullable<Json>
          processed_at: string | null
          processing_error: string | null
          razorpay_order_id: string | null
          razorpay_payment_id: string | null
          received_at: string
        }
        ComputedFields: never
        Insert: {
          event_id: string
          event_type: string
          id?: string
          payload: NonNullable<Json>
          processed_at?: string | null
          processing_error?: string | null
          razorpay_order_id?: string | null
          razorpay_payment_id?: string | null
          received_at?: string
        }
        Update: {
          event_id?: string
          event_type?: string
          id?: string
          payload?: NonNullable<Json>
          processed_at?: string | null
          processing_error?: string | null
          razorpay_order_id?: string | null
          razorpay_payment_id?: string | null
          received_at?: string
        }
        Relationships: []
      }
      role_permissions: {
        Row: {
          created_at: string
          id: string
          permission_key: string
          role_key: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          permission_key: string
          role_key: string
        }
        Update: {
          created_at?: string
          id?: string
          permission_key?: string
          role_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "role_permissions_permission_key_fkey"
            columns: ["permission_key"]
            isOneToOne: false
            referencedRelation: "permissions"
            referencedColumns: ["key"]
          },
          {
            foreignKeyName: "role_permissions_role_key_fkey"
            columns: ["role_key"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["key"]
          },
        ]
      }
      roles: {
        Row: {
          created_at: string
          description: string | null
          id: string
          is_system: boolean
          key: string
          label: string
          sort_order: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          is_system?: boolean
          key: string
          label: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          is_system?: boolean
          key?: string
          label?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: []
      }
      room_maintenance: {
        Row: {
          active: boolean
          blocked_at: string
          blocked_by: string | null
          created_at: string
          end_date: string
          id: string
          reason: string | null
          room_id: string
          start_date: string
          unblocked_at: string | null
          unblocked_by: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          blocked_at?: string
          blocked_by?: string | null
          created_at?: string
          end_date: string
          id?: string
          reason?: string | null
          room_id: string
          start_date: string
          unblocked_at?: string | null
          unblocked_by?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          active?: boolean
          blocked_at?: string
          blocked_by?: string | null
          created_at?: string
          end_date?: string
          id?: string
          reason?: string | null
          room_id?: string
          start_date?: string
          unblocked_at?: string | null
          unblocked_by?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "room_maintenance_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      room_rates: {
        Row: {
          default_rate: number
          property_id: string
          room_type: string
          updated_at: string
          updated_by: string | null
          weekday_rate: number | null
          weekend_rate: number | null
        }
        ComputedFields: never
        Insert: {
          default_rate?: number
          property_id?: string
          room_type: string
          updated_at?: string
          updated_by?: string | null
          weekday_rate?: number | null
          weekend_rate?: number | null
        }
        Update: {
          default_rate?: number
          property_id?: string
          room_type?: string
          updated_at?: string
          updated_by?: string | null
          weekday_rate?: number | null
          weekend_rate?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "room_rates_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      rooms: {
        Row: {
          active: boolean
          created_at: string
          floor: number
          guide_notes: NonNullable<Json>
          hk_status_changed_at: string | null
          hk_status_changed_by: string | null
          housekeeping_status: Database["public"]["Enums"]["housekeeping_status"]
          id: string
          notes: string | null
          property_id: string
          room_number: string
          room_type: string
          service_qr_token: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          floor: number
          guide_notes?: NonNullable<Json>
          hk_status_changed_at?: string | null
          hk_status_changed_by?: string | null
          housekeeping_status?: Database["public"]["Enums"]["housekeeping_status"]
          id?: string
          notes?: string | null
          property_id?: string
          room_number: string
          room_type?: string
          service_qr_token?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          active?: boolean
          created_at?: string
          floor?: number
          guide_notes?: NonNullable<Json>
          hk_status_changed_at?: string | null
          hk_status_changed_by?: string | null
          housekeeping_status?: Database["public"]["Enums"]["housekeeping_status"]
          id?: string
          notes?: string | null
          property_id?: string
          room_number?: string
          room_type?: string
          service_qr_token?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "rooms_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      salary_advances: {
        Row: {
          advance_date: string
          amount: number
          cash_tx_id: string | null
          created_at: string
          id: string
          notes: string | null
          payment_mode: string | null
          recovered_amount: number
          recovered_in_month: string | null
          recovery_history: NonNullable<Json>
          staff_id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          advance_date?: string
          amount: number
          cash_tx_id?: string | null
          created_at?: string
          id?: string
          notes?: string | null
          payment_mode?: string | null
          recovered_amount?: number
          recovered_in_month?: string | null
          recovery_history?: NonNullable<Json>
          staff_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          advance_date?: string
          amount?: number
          cash_tx_id?: string | null
          created_at?: string
          id?: string
          notes?: string | null
          payment_mode?: string | null
          recovered_amount?: number
          recovered_in_month?: string | null
          recovery_history?: NonNullable<Json>
          staff_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "salary_advances_cash_tx_id_fkey"
            columns: ["cash_tx_id"]
            isOneToOne: false
            referencedRelation: "cash_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "salary_advances_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      salary_payments: {
        Row: {
          absent_days: number
          absent_deduction: number
          advance_recovery: number
          allowance_component: number
          basic_component: number
          bonus: number
          cash_tx_id: string | null
          created_at: string
          esi_deduction: number
          gross: number
          halfday_count: number
          halfday_deduction: number
          hra_component: number
          id: string
          incentives: number
          late_fine_deduction: number
          leave_days: number
          month: string
          net: number
          notes: string | null
          other_deductions: number
          overtime_hours: number
          overtime_pay: number
          paid_amount: number
          paid_at: string | null
          paid_leave_days: number
          pay_type: string
          payment_mode: string | null
          payslip_shared_at: string | null
          pf_deduction: number
          present_days: number
          pt_deduction: number
          salary_period_from: string | null
          salary_period_to: string | null
          staff_id: string
          status: string
          tds_deduction: number
          updated_at: string
          user_id: string
          week_off_days: number
          working_days_basis: string
        }
        ComputedFields: never
        Insert: {
          absent_days?: number
          absent_deduction?: number
          advance_recovery?: number
          allowance_component?: number
          basic_component?: number
          bonus?: number
          cash_tx_id?: string | null
          created_at?: string
          esi_deduction?: number
          gross?: number
          halfday_count?: number
          halfday_deduction?: number
          hra_component?: number
          id?: string
          incentives?: number
          late_fine_deduction?: number
          leave_days?: number
          month: string
          net?: number
          notes?: string | null
          other_deductions?: number
          overtime_hours?: number
          overtime_pay?: number
          paid_amount?: number
          paid_at?: string | null
          paid_leave_days?: number
          pay_type?: string
          payment_mode?: string | null
          payslip_shared_at?: string | null
          pf_deduction?: number
          present_days?: number
          pt_deduction?: number
          salary_period_from?: string | null
          salary_period_to?: string | null
          staff_id: string
          status?: string
          tds_deduction?: number
          updated_at?: string
          user_id: string
          week_off_days?: number
          working_days_basis?: string
        }
        Update: {
          absent_days?: number
          absent_deduction?: number
          advance_recovery?: number
          allowance_component?: number
          basic_component?: number
          bonus?: number
          cash_tx_id?: string | null
          created_at?: string
          esi_deduction?: number
          gross?: number
          halfday_count?: number
          halfday_deduction?: number
          hra_component?: number
          id?: string
          incentives?: number
          late_fine_deduction?: number
          leave_days?: number
          month?: string
          net?: number
          notes?: string | null
          other_deductions?: number
          overtime_hours?: number
          overtime_pay?: number
          paid_amount?: number
          paid_at?: string | null
          paid_leave_days?: number
          pay_type?: string
          payment_mode?: string | null
          payslip_shared_at?: string | null
          pf_deduction?: number
          present_days?: number
          pt_deduction?: number
          salary_period_from?: string | null
          salary_period_to?: string | null
          staff_id?: string
          status?: string
          tds_deduction?: number
          updated_at?: string
          user_id?: string
          week_off_days?: number
          working_days_basis?: string
        }
        Relationships: [
          {
            foreignKeyName: "salary_payments_cash_tx_id_fkey"
            columns: ["cash_tx_id"]
            isOneToOne: false
            referencedRelation: "cash_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "salary_payments_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      staff: {
        Row: {
          accommodation_provided: boolean
          active: boolean
          alternate_week_off: boolean
          auth_user_id: string | null
          available_in_cashbook: boolean
          available_in_complaints: boolean
          available_in_dues: boolean
          bank_account_number: string | null
          basic_salary: number | null
          created_at: string
          daily_rate: number | null
          date_of_joining: string | null
          default_shift_id: string | null
          department: string | null
          designation: string | null
          employee_code: string | null
          esi_employee_pct: number
          esi_employer_pct: number
          esi_enabled: boolean
          face_descriptor: Json | null
          face_enrolled_at: string | null
          face_photo_path: string | null
          food_provided: boolean
          geofence_required: boolean
          hourly_rate: number | null
          hra_amount: number
          id: string
          ifsc_code: string | null
          leave_quota_cl: number
          leave_quota_el: number
          leave_quota_sl: number
          mobile: string | null
          monthly_salary: number | null
          name: string
          other_allowance: number
          pay_type: string
          pf_employee_pct: number
          pf_employer_pct: number
          pf_enabled: boolean
          property_id: string
          pt_amount: number
          tds_amount: number
          updated_at: string
          upi_id: string | null
          user_id: string
          weekly_off_days: number[]
        }
        ComputedFields: never
        Insert: {
          accommodation_provided?: boolean
          active?: boolean
          alternate_week_off?: boolean
          auth_user_id?: string | null
          available_in_cashbook?: boolean
          available_in_complaints?: boolean
          available_in_dues?: boolean
          bank_account_number?: string | null
          basic_salary?: number | null
          created_at?: string
          daily_rate?: number | null
          date_of_joining?: string | null
          default_shift_id?: string | null
          department?: string | null
          designation?: string | null
          employee_code?: string | null
          esi_employee_pct?: number
          esi_employer_pct?: number
          esi_enabled?: boolean
          face_descriptor?: Json | null
          face_enrolled_at?: string | null
          face_photo_path?: string | null
          food_provided?: boolean
          geofence_required?: boolean
          hourly_rate?: number | null
          hra_amount?: number
          id?: string
          ifsc_code?: string | null
          leave_quota_cl?: number
          leave_quota_el?: number
          leave_quota_sl?: number
          mobile?: string | null
          monthly_salary?: number | null
          name: string
          other_allowance?: number
          pay_type?: string
          pf_employee_pct?: number
          pf_employer_pct?: number
          pf_enabled?: boolean
          property_id?: string
          pt_amount?: number
          tds_amount?: number
          updated_at?: string
          upi_id?: string | null
          user_id: string
          weekly_off_days?: number[]
        }
        Update: {
          accommodation_provided?: boolean
          active?: boolean
          alternate_week_off?: boolean
          auth_user_id?: string | null
          available_in_cashbook?: boolean
          available_in_complaints?: boolean
          available_in_dues?: boolean
          bank_account_number?: string | null
          basic_salary?: number | null
          created_at?: string
          daily_rate?: number | null
          date_of_joining?: string | null
          default_shift_id?: string | null
          department?: string | null
          designation?: string | null
          employee_code?: string | null
          esi_employee_pct?: number
          esi_employer_pct?: number
          esi_enabled?: boolean
          face_descriptor?: Json | null
          face_enrolled_at?: string | null
          face_photo_path?: string | null
          food_provided?: boolean
          geofence_required?: boolean
          hourly_rate?: number | null
          hra_amount?: number
          id?: string
          ifsc_code?: string | null
          leave_quota_cl?: number
          leave_quota_el?: number
          leave_quota_sl?: number
          mobile?: string | null
          monthly_salary?: number | null
          name?: string
          other_allowance?: number
          pay_type?: string
          pf_employee_pct?: number
          pf_employer_pct?: number
          pf_enabled?: boolean
          property_id?: string
          pt_amount?: number
          tds_amount?: number
          updated_at?: string
          upi_id?: string | null
          user_id?: string
          weekly_off_days?: number[]
        }
        Relationships: [
          {
            foreignKeyName: "staff_default_shift_id_fkey"
            columns: ["default_shift_id"]
            isOneToOne: false
            referencedRelation: "staff_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "staff_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      staff_attendance: {
        Row: {
          check_in_time: string | null
          check_out_time: string | null
          created_at: string
          date: string
          early_out_minutes: number
          face_distance: number | null
          geo_verified: boolean
          id: string
          late_fine_amount: number
          late_minutes: number
          notes: string | null
          overtime_approved: boolean
          overtime_minutes: number
          punch_lat: number | null
          punch_lng: number | null
          punch_method: string
          selfie_path: string | null
          shift_id: string | null
          staff_id: string
          status: Database["public"]["Enums"]["attendance_status"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          check_in_time?: string | null
          check_out_time?: string | null
          created_at?: string
          date: string
          early_out_minutes?: number
          face_distance?: number | null
          geo_verified?: boolean
          id?: string
          late_fine_amount?: number
          late_minutes?: number
          notes?: string | null
          overtime_approved?: boolean
          overtime_minutes?: number
          punch_lat?: number | null
          punch_lng?: number | null
          punch_method?: string
          selfie_path?: string | null
          shift_id?: string | null
          staff_id: string
          status: Database["public"]["Enums"]["attendance_status"]
          updated_at?: string
          user_id: string
        }
        Update: {
          check_in_time?: string | null
          check_out_time?: string | null
          created_at?: string
          date?: string
          early_out_minutes?: number
          face_distance?: number | null
          geo_verified?: boolean
          id?: string
          late_fine_amount?: number
          late_minutes?: number
          notes?: string | null
          overtime_approved?: boolean
          overtime_minutes?: number
          punch_lat?: number | null
          punch_lng?: number | null
          punch_method?: string
          selfie_path?: string | null
          shift_id?: string | null
          staff_id?: string
          status?: Database["public"]["Enums"]["attendance_status"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "staff_attendance_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "staff_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "staff_attendance_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      staff_documents: {
        Row: {
          created_at: string
          doc_type: string
          file_name: string
          file_path: string
          file_size_bytes: number | null
          id: string
          mime_type: string | null
          notes: string | null
          staff_id: string
          updated_at: string
          uploaded_at: string
          uploaded_by: string | null
          uploaded_by_name: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          doc_type: string
          file_name: string
          file_path: string
          file_size_bytes?: number | null
          id?: string
          mime_type?: string | null
          notes?: string | null
          staff_id: string
          updated_at?: string
          uploaded_at?: string
          uploaded_by?: string | null
          uploaded_by_name?: string | null
        }
        Update: {
          created_at?: string
          doc_type?: string
          file_name?: string
          file_path?: string
          file_size_bytes?: number | null
          id?: string
          mime_type?: string | null
          notes?: string | null
          staff_id?: string
          updated_at?: string
          uploaded_at?: string
          uploaded_by?: string | null
          uploaded_by_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "staff_documents_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      staff_leave_requests: {
        Row: {
          created_at: string
          days_count: number
          from_date: string
          id: string
          leave_type: string
          property_id: string
          reason: string | null
          requested_by: string | null
          review_notes: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          staff_id: string
          status: string
          to_date: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          days_count: number
          from_date: string
          id?: string
          leave_type: string
          property_id?: string
          reason?: string | null
          requested_by?: string | null
          review_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          staff_id: string
          status?: string
          to_date: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          days_count?: number
          from_date?: string
          id?: string
          leave_type?: string
          property_id?: string
          reason?: string | null
          requested_by?: string | null
          review_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          staff_id?: string
          status?: string
          to_date?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "staff_leave_requests_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "staff_leave_requests_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "staff"
            referencedColumns: ["id"]
          },
        ]
      }
      staff_shifts: {
        Row: {
          active: boolean
          code: string | null
          created_at: string
          end_time: string
          grace_minutes: number
          half_day_threshold_minutes: number
          id: string
          is_overnight: boolean
          late_fine_amount: number
          late_fine_type: string
          name: string
          overtime_grace_minutes: number
          overtime_multiplier: number
          property_id: string
          start_time: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          code?: string | null
          created_at?: string
          end_time: string
          grace_minutes?: number
          half_day_threshold_minutes?: number
          id?: string
          is_overnight?: boolean
          late_fine_amount?: number
          late_fine_type?: string
          name: string
          overtime_grace_minutes?: number
          overtime_multiplier?: number
          property_id?: string
          start_time: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          code?: string | null
          created_at?: string
          end_time?: string
          grace_minutes?: number
          half_day_threshold_minutes?: number
          id?: string
          is_overnight?: boolean
          late_fine_amount?: number
          late_fine_type?: string
          name?: string
          overtime_grace_minutes?: number
          overtime_multiplier?: number
          property_id?: string
          start_time?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "staff_shifts_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      tasks: {
        Row: {
          completed_at: string | null
          created_at: string
          customer_id: string | null
          due_date: string | null
          id: string
          notes: string | null
          priority: string
          property_id: string
          quote_id: string | null
          status: string
          title: string
          type: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          completed_at?: string | null
          created_at?: string
          customer_id?: string | null
          due_date?: string | null
          id?: string
          notes?: string | null
          priority?: string
          property_id?: string
          quote_id?: string | null
          status?: string
          title: string
          type?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          customer_id?: string | null
          due_date?: string | null
          id?: string
          notes?: string | null
          priority?: string
          property_id?: string
          quote_id?: string | null
          status?: string
          title?: string
          type?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tasks_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      user_permission_overrides: {
        Row: {
          created_at: string
          created_by: string | null
          expires_at: string | null
          granted: boolean
          id: string
          notes: string | null
          permission_key: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          expires_at?: string | null
          granted: boolean
          id?: string
          notes?: string | null
          permission_key: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          expires_at?: string | null
          granted?: boolean
          id?: string
          notes?: string | null
          permission_key?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_permission_overrides_permission_key_fkey"
            columns: ["permission_key"]
            isOneToOne: false
            referencedRelation: "permissions"
            referencedColumns: ["key"]
          },
        ]
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      vendors: {
        Row: {
          active: boolean
          address: string | null
          alt_phones: string[]
          contact_person: string
          created_at: string
          gstin: string | null
          id: string
          maps_url: string | null
          name: string
          notes: string | null
          pan: string | null
          phone: string
          property_id: string
          state_code: string | null
          updated_at: string
          user_id: string | null
          vendor_kind: string[]
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          address?: string | null
          alt_phones?: string[]
          contact_person: string
          created_at?: string
          gstin?: string | null
          id?: string
          maps_url?: string | null
          name: string
          notes?: string | null
          pan?: string | null
          phone: string
          property_id: string
          state_code?: string | null
          updated_at?: string
          user_id?: string | null
          vendor_kind?: string[]
        }
        Update: {
          active?: boolean
          address?: string | null
          alt_phones?: string[]
          contact_person?: string
          created_at?: string
          gstin?: string | null
          id?: string
          maps_url?: string | null
          name?: string
          notes?: string | null
          pan?: string | null
          phone?: string
          property_id?: string
          state_code?: string | null
          updated_at?: string
          user_id?: string | null
          vendor_kind?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "vendors_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_actions: {
        Row: {
          action_type: string
          call_id: string
          created_at: string
          entity_id: string | null
          entity_type: string | null
          error_code: string | null
          id: string
          idempotency_key: string
          property_id: string
          request_payload: NonNullable<Json>
          result_payload: NonNullable<Json>
          status: string
        }
        ComputedFields: never
        Insert: {
          action_type: string
          call_id: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          error_code?: string | null
          id?: string
          idempotency_key: string
          property_id: string
          request_payload?: NonNullable<Json>
          result_payload?: NonNullable<Json>
          status?: string
        }
        Update: {
          action_type?: string
          call_id?: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          error_code?: string | null
          id?: string
          idempotency_key?: string
          property_id?: string
          request_payload?: NonNullable<Json>
          result_payload?: NonNullable<Json>
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_actions_call_id_property_id_fkey"
            columns: ["call_id", "property_id"]
            isOneToOne: false
            referencedRelation: "voice_calls"
            referencedColumns: ["id", "property_id"]
          },
          {
            foreignKeyName: "voice_actions_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_agent_configs: {
        Row: {
          agent_id: string
          booking_enabled: boolean
          created_at: string
          created_by: string | null
          disclosure_text: string
          enabled_tools: string[]
          fallback_language: string
          greeting: string
          id: string
          languages: string[]
          max_call_seconds: number
          outbound_enabled: boolean
          prompt_policy: NonNullable<Json>
          property_id: string
          recording_enabled: boolean
          version: number
          voice: string
        }
        ComputedFields: never
        Insert: {
          agent_id: string
          booking_enabled?: boolean
          created_at?: string
          created_by?: string | null
          disclosure_text?: string
          enabled_tools?: string[]
          fallback_language?: string
          greeting?: string
          id?: string
          languages?: string[]
          max_call_seconds?: number
          outbound_enabled?: boolean
          prompt_policy?: NonNullable<Json>
          property_id: string
          recording_enabled?: boolean
          version: number
          voice?: string
        }
        Update: {
          agent_id?: string
          booking_enabled?: boolean
          created_at?: string
          created_by?: string | null
          disclosure_text?: string
          enabled_tools?: string[]
          fallback_language?: string
          greeting?: string
          id?: string
          languages?: string[]
          max_call_seconds?: number
          outbound_enabled?: boolean
          prompt_policy?: NonNullable<Json>
          property_id?: string
          recording_enabled?: boolean
          version?: number
          voice?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_agent_configs_agent_id_property_id_fkey"
            columns: ["agent_id", "property_id"]
            isOneToOne: false
            referencedRelation: "voice_agents"
            referencedColumns: ["id", "property_id"]
          },
          {
            foreignKeyName: "voice_agent_configs_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "voice_agent_configs_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_agents: {
        Row: {
          active_config_id: string | null
          created_at: string
          enabled: boolean
          id: string
          name: string
          persona: string
          property_id: string
          provider_key: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active_config_id?: string | null
          created_at?: string
          enabled?: boolean
          id?: string
          name: string
          persona?: string
          property_id: string
          provider_key?: string
          updated_at?: string
        }
        Update: {
          active_config_id?: string | null
          created_at?: string
          enabled?: boolean
          id?: string
          name?: string
          persona?: string
          property_id?: string
          provider_key?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_agents_active_config_fk"
            columns: ["active_config_id", "property_id"]
            isOneToOne: false
            referencedRelation: "voice_agent_configs"
            referencedColumns: ["id", "property_id"]
          },
          {
            foreignKeyName: "voice_agents_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: true
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_call_artifacts: {
        Row: {
          call_id: string
          consent_state: string
          created_at: string
          disclosure_state: string
          expires_at: string | null
          id: string
          property_id: string
          recording_path: string | null
          transcript: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          call_id: string
          consent_state?: string
          created_at?: string
          disclosure_state?: string
          expires_at?: string | null
          id?: string
          property_id: string
          recording_path?: string | null
          transcript?: string | null
          updated_at?: string
        }
        Update: {
          call_id?: string
          consent_state?: string
          created_at?: string
          disclosure_state?: string
          expires_at?: string | null
          id?: string
          property_id?: string
          recording_path?: string | null
          transcript?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_call_artifacts_call_id_property_id_fkey"
            columns: ["call_id", "property_id"]
            isOneToOne: false
            referencedRelation: "voice_calls"
            referencedColumns: ["id", "property_id"]
          },
          {
            foreignKeyName: "voice_call_artifacts_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_call_private: {
        Row: {
          call_id: string
          callee_e164: string | null
          caller_e164: string | null
          created_at: string
          id: string
          property_id: string
          provider_metadata: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          call_id: string
          callee_e164?: string | null
          caller_e164?: string | null
          created_at?: string
          id?: string
          property_id: string
          provider_metadata?: NonNullable<Json>
        }
        Update: {
          call_id?: string
          callee_e164?: string | null
          caller_e164?: string | null
          created_at?: string
          id?: string
          property_id?: string
          provider_metadata?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "voice_call_private_call_id_property_id_fkey"
            columns: ["call_id", "property_id"]
            isOneToOne: false
            referencedRelation: "voice_calls"
            referencedColumns: ["id", "property_id"]
          },
          {
            foreignKeyName: "voice_call_private_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_calls: {
        Row: {
          agent_id: string
          answered_at: string | null
          caller_masked: string | null
          config_id: string
          created_at: string
          detected_language: string | null
          direction: string
          duration_seconds: number | null
          ended_at: string | null
          error_code: string | null
          id: string
          number_id: string
          property_id: string
          provider_call_id: string
          provider_key: string
          resolution: string | null
          started_at: string
          status: string
          summary: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          agent_id: string
          answered_at?: string | null
          caller_masked?: string | null
          config_id: string
          created_at?: string
          detected_language?: string | null
          direction: string
          duration_seconds?: number | null
          ended_at?: string | null
          error_code?: string | null
          id?: string
          number_id: string
          property_id: string
          provider_call_id: string
          provider_key: string
          resolution?: string | null
          started_at?: string
          status: string
          summary?: string | null
          updated_at?: string
        }
        Update: {
          agent_id?: string
          answered_at?: string | null
          caller_masked?: string | null
          config_id?: string
          created_at?: string
          detected_language?: string | null
          direction?: string
          duration_seconds?: number | null
          ended_at?: string | null
          error_code?: string | null
          id?: string
          number_id?: string
          property_id?: string
          provider_call_id?: string
          provider_key?: string
          resolution?: string | null
          started_at?: string
          status?: string
          summary?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_calls_agent_id_property_id_fkey"
            columns: ["agent_id", "property_id"]
            isOneToOne: false
            referencedRelation: "voice_agents"
            referencedColumns: ["id", "property_id"]
          },
          {
            foreignKeyName: "voice_calls_config_id_property_id_fkey"
            columns: ["config_id", "property_id"]
            isOneToOne: false
            referencedRelation: "voice_agent_configs"
            referencedColumns: ["id", "property_id"]
          },
          {
            foreignKeyName: "voice_calls_number_id_property_id_fkey"
            columns: ["number_id", "property_id"]
            isOneToOne: false
            referencedRelation: "voice_phone_numbers"
            referencedColumns: ["id", "property_id"]
          },
          {
            foreignKeyName: "voice_calls_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_knowledge_sources: {
        Row: {
          content: string
          content_hash: string | null
          created_at: string
          id: string
          language: string
          property_id: string
          source_ref: string | null
          source_type: string
          status: string
          title: string
          updated_at: string
          verified_at: string | null
          verified_by: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          content?: string
          content_hash?: string | null
          created_at?: string
          id?: string
          language?: string
          property_id: string
          source_ref?: string | null
          source_type: string
          status?: string
          title: string
          updated_at?: string
          verified_at?: string | null
          verified_by?: string | null
          version?: number
        }
        Update: {
          content?: string
          content_hash?: string | null
          created_at?: string
          id?: string
          language?: string
          property_id?: string
          source_ref?: string | null
          source_type?: string
          status?: string
          title?: string
          updated_at?: string
          verified_at?: string | null
          verified_by?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "voice_knowledge_sources_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "voice_knowledge_sources_verified_by_fkey"
            columns: ["verified_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_phone_numbers: {
        Row: {
          active: boolean
          agent_id: string
          created_at: string
          did_e164: string
          id: string
          property_id: string
          provider_key: string
          provider_number_ref: string | null
          routing_metadata: NonNullable<Json>
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          agent_id: string
          created_at?: string
          did_e164: string
          id?: string
          property_id: string
          provider_key: string
          provider_number_ref?: string | null
          routing_metadata?: NonNullable<Json>
          updated_at?: string
        }
        Update: {
          active?: boolean
          agent_id?: string
          created_at?: string
          did_e164?: string
          id?: string
          property_id?: string
          provider_key?: string
          provider_number_ref?: string | null
          routing_metadata?: NonNullable<Json>
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_phone_numbers_agent_id_property_id_fkey"
            columns: ["agent_id", "property_id"]
            isOneToOne: false
            referencedRelation: "voice_agents"
            referencedColumns: ["id", "property_id"]
          },
          {
            foreignKeyName: "voice_phone_numbers_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_transfer_contacts: {
        Row: {
          active: boolean
          business_hours: NonNullable<Json>
          created_at: string
          destination_e164: string
          id: string
          is_fallback: boolean
          label: string
          priority: number
          property_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          business_hours?: NonNullable<Json>
          created_at?: string
          destination_e164: string
          id?: string
          is_fallback?: boolean
          label: string
          priority?: number
          property_id: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          business_hours?: NonNullable<Json>
          created_at?: string
          destination_e164?: string
          id?: string
          is_fallback?: boolean
          label?: string
          priority?: number
          property_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_transfer_contacts_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_transfer_logs: {
        Row: {
          call_id: string
          contact_id: string | null
          created_at: string
          ended_at: string | null
          failure_reason: string | null
          id: string
          property_id: string
          started_at: string
          status: string
        }
        ComputedFields: never
        Insert: {
          call_id: string
          contact_id?: string | null
          created_at?: string
          ended_at?: string | null
          failure_reason?: string | null
          id?: string
          property_id: string
          started_at?: string
          status: string
        }
        Update: {
          call_id?: string
          contact_id?: string | null
          created_at?: string
          ended_at?: string | null
          failure_reason?: string | null
          id?: string
          property_id?: string
          started_at?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_transfer_logs_call_id_property_id_fkey"
            columns: ["call_id", "property_id"]
            isOneToOne: false
            referencedRelation: "voice_calls"
            referencedColumns: ["id", "property_id"]
          },
          {
            foreignKeyName: "voice_transfer_logs_contact_id_property_id_fkey"
            columns: ["contact_id", "property_id"]
            isOneToOne: false
            referencedRelation: "voice_transfer_contacts"
            referencedColumns: ["id", "property_id"]
          },
          {
            foreignKeyName: "voice_transfer_logs_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_usage: {
        Row: {
          call_id: string
          created_at: string
          currency: string
          id: string
          meter_type: string
          property_id: string
          provider_key: string
          quantity: number
          rate_card_version: string
          total_cost: number | null
          unit: string
          unit_cost: number | null
        }
        ComputedFields: never
        Insert: {
          call_id: string
          created_at?: string
          currency?: string
          id?: string
          meter_type: string
          property_id: string
          provider_key: string
          quantity?: number
          rate_card_version?: string
          total_cost?: number | null
          unit: string
          unit_cost?: number | null
        }
        Update: {
          call_id?: string
          created_at?: string
          currency?: string
          id?: string
          meter_type?: string
          property_id?: string
          provider_key?: string
          quantity?: number
          rate_card_version?: string
          total_cost?: number | null
          unit?: string
          unit_cost?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "voice_usage_call_id_property_id_fkey"
            columns: ["call_id", "property_id"]
            isOneToOne: false
            referencedRelation: "voice_calls"
            referencedColumns: ["id", "property_id"]
          },
          {
            foreignKeyName: "voice_usage_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_webhook_events: {
        Row: {
          created_at: string
          event_type: string
          id: string
          payload: NonNullable<Json>
          processed_at: string | null
          processing_error: string | null
          property_id: string | null
          provider_event_id: string
          provider_key: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_type: string
          id?: string
          payload?: NonNullable<Json>
          processed_at?: string | null
          processing_error?: string | null
          property_id?: string | null
          provider_event_id: string
          provider_key: string
        }
        Update: {
          created_at?: string
          event_type?: string
          id?: string
          payload?: NonNullable<Json>
          processed_at?: string | null
          processing_error?: string | null
          property_id?: string | null
          provider_event_id?: string
          provider_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_webhook_events_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "properties"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      backfill_booking_item_segment_links: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      backfill_booking_item_segment_links_for_booking: {
        Args: { p_booking_id: string }
        Returns: undefined
      }
      can_access_booking_payment: {
        Args: { p_booking_id: string }
        Returns: boolean
      }
      can_access_frontdesk_data: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      can_cancel_bookings: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      can_write_app_setting: { Args: { p_key: string }; Returns: boolean }
      claim_due_conversion_events: {
        Args: { p_lease_seconds?: number; p_limit?: number }
        Returns: {
          attempts: number
          attribution: Json | null
          booking_id: string | null
          booking_reference: string
          channel: string
          created_at: string
          currency: string
          event_name: string
          id: string
          idempotency_key: string
          last_error: string | null
          lease_expires_at: string | null
          lease_token: string | null
          max_attempts: number
          next_retry_at: string
          payload: NonNullable<Json>
          property_id: string
          sent_at: string | null
          status: Database["public"]["Enums"]["conversion_event_status"]
          updated_at: string
          value_inr: number
        }[]
        SetofOptions: {
          from: "*"
          to: "conversion_events"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      cleanup_expired_guest_documents: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      confirm_laundry_return: {
        Args: {
          p_batch_id: string
          p_lines: Json
          p_performer_id: string
          p_performer_name: string
          p_return_photo_path: string
          p_return_remarks: string
        }
        Returns: {
          batch_number: string | null
          business_date: string
          cancelled_at: string | null
          cancelled_by_name: string | null
          cancelled_by_user_id: string | null
          correlation_id: string
          created_at: string
          id: string
          invoice_id: string | null
          pickup_photo_paths: string[]
          pickup_remarks: string | null
          pickup_slip_photo_path: string | null
          property_id: string
          return_photo_path: string | null
          return_photo_paths: string[]
          return_remarks: string | null
          returned_at: string | null
          returned_by_name: string | null
          returned_by_user_id: string | null
          sent_at: string
          sent_by_name: string | null
          sent_by_user_id: string | null
          state: Database["public"]["Enums"]["laundry_batch_state"]
          updated_at: string
          vendor_id: string
          vendor_name_at_time: string
          vendor_slip_number: string | null
        }
        SetofOptions: {
          from: "*"
          to: "laundry_batches"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      consume_portal_lookup_attempt: {
        Args: {
          p_client_key: string
          p_max_attempts?: number
          p_window_minutes?: number
        }
        Returns: Json
      }
      consume_voice_booking_verification_attempt: {
        Args: {
          p_call_id: string
          p_max_attempts?: number
          p_property_id: string
          p_window_minutes?: number
        }
        Returns: Json
      }
      create_fenced_voice_service_ticket: {
        Args: {
          p_booking_id?: string
          p_business_date?: string
          p_call_id: string
          p_category?: string
          p_claim_id: string
          p_customer_id?: string
          p_description?: string
          p_item_name?: string
          p_lease_token: string
          p_owner_user_id?: string
          p_priority?: string
          p_property_id: string
          p_quantity?: number
          p_request_source?: string
          p_requested_by_name?: string
          p_room_id: string
          p_service_table: string
          p_sla_due_at?: string
          p_sla_minutes?: number
        }
        Returns: Json
      }
      create_laundry_batch: {
        Args: {
          p_business_date: string
          p_lines: Json
          p_performer_id: string
          p_performer_name: string
          p_pickup_remarks: string
          p_pickup_slip_photo_path: string
          p_vendor_id: string
          p_vendor_name: string
          p_vendor_slip_number: string
        }
        Returns: {
          batch_number: string | null
          business_date: string
          cancelled_at: string | null
          cancelled_by_name: string | null
          cancelled_by_user_id: string | null
          correlation_id: string
          created_at: string
          id: string
          invoice_id: string | null
          pickup_photo_paths: string[]
          pickup_remarks: string | null
          pickup_slip_photo_path: string | null
          property_id: string
          return_photo_path: string | null
          return_photo_paths: string[]
          return_remarks: string | null
          returned_at: string | null
          returned_by_name: string | null
          returned_by_user_id: string | null
          sent_at: string
          sent_by_name: string | null
          sent_by_user_id: string | null
          state: Database["public"]["Enums"]["laundry_batch_state"]
          updated_at: string
          vendor_id: string
          vendor_name_at_time: string
          vendor_slip_number: string | null
        }
        SetofOptions: {
          from: "*"
          to: "laundry_batches"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_whatsapp_room_draft: {
        Args: { p_booking: Json; p_items: Json }
        Returns: string
      }
      current_actor: {
        Args: Record<PropertyKey, never>
        Returns: {
          display_name: string
          role: string
          uid: string
        }[]
      }
      current_assigned_kitchen_id: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      current_assigned_property_id: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      current_housekeeping_room_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      delete_booking_payment_atomic: {
        Args: { p_actor_email?: string; p_id: string }
        Returns: Json
      }
      enroll_staff_face_for_kiosk: {
        Args: {
          _face_descriptor: Json
          _face_photo_path?: string
          _staff_id: string
        }
        Returns: string
      }
      expire_guest_documents_for_booking: {
        Args: { p_booking_id: string }
        Returns: undefined
      }
      get_room_occupancy_segments: {
        Args: { p_booking_id?: string }
        Returns: {
          assignment_id: string
          booking_id: string
          created_at: string
          end_date: string
          ended_reason: string
          room_id: string
          start_date: string
        }[]
      }
      has_kitchen_access: { Args: { p_kitchen_id: string }; Returns: boolean }
      has_permission: {
        Args: { _permission_key: string; _user_id: string }
        Returns: boolean
      }
      has_property_access: { Args: { p_property_id: string }; Returns: boolean }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      is_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_cash_tx_locked: { Args: { p_occurred_at: string }; Returns: boolean }
      is_kitchen_role: { Args: Record<PropertyKey, never>; Returns: boolean }
      log_activity: {
        Args: {
          p_action: string
          p_after?: Json
          p_before?: Json
          p_correlation_id?: string
          p_entity_id?: string
          p_entity_reference?: string
          p_entity_type?: string
          p_metadata?: Json
          p_page: string
          p_property_id?: string
          p_source?: string
          p_summary?: string
        }
        Returns: string
      }
      my_permissions: { Args: Record<PropertyKey, never>; Returns: string[] }
      next_laundry_batch_number: {
        Args: { p_business_date: string }
        Returns: string
      }
      normalize_phone_in: { Args: { p: string }; Returns: string }
      process_ota_cancellation: {
        Args: {
          p_booking_id: string
          p_external_ref: string
          p_integration_id: string
          p_provider: string
        }
        Returns: number
      }
      recompute_booking_advance: {
        Args: { p_booking_id: string }
        Returns: undefined
      }
      recompute_customer_bookings: {
        Args: { p_customer_id: string }
        Returns: undefined
      }
      recompute_customer_stats: {
        Args: { p_customer_id: string }
        Returns: undefined
      }
      recompute_inventory_stock: {
        Args: { p_item_id: string }
        Returns: number
      }
      reconcile_checkin_room_links: {
        Args: { p_booking_id: string }
        Returns: undefined
      }
      record_ota_prepaid: {
        Args: {
          p_booking_id: string
          p_external_ref: string
          p_provider: string
          p_total: number
        }
        Returns: number
      }
      refresh_unassigned_ota_items: {
        Args: { p_booking_id: string; p_items: Json }
        Returns: boolean
      }
      rename_room_category: {
        Args: { p_new_name: string; p_old_name: string; p_property_id: string }
        Returns: Json
      }
      report_voice_call_state_atomic: {
        Args: {
          p_call_session_id: string
          p_error_code?: string
          p_next_status: string
          p_property_id: string
          p_webhook_event_id?: string
        }
        Returns: Json
      }
      resolve_username_to_email: {
        Args: { _username: string }
        Returns: string
      }
      settle_vendor_with_expense: {
        Args: {
          p_amount_paid: number
          p_category_name?: string
          p_created_by?: string
          p_itr_head?: string
          p_kitchen_id: string
          p_kot_ids: string[]
          p_notes?: string
          p_occurred_at?: string
          p_payment_mode: string
          p_payment_reference: string
          p_property_id: string
          p_staff_id?: string
          p_staff_name?: string
        }
        Returns: Json
      }
      split_room_assignment: {
        Args: {
          p_booking_id: string
          p_effective_date?: string
          p_new_room_id: string
          p_old_assignment_id: string
        }
        Returns: string
      }
      sweep_abandoned_leads: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      sweep_expired_draft_bookings: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      sweep_lost_leads: { Args: Record<PropertyKey, never>; Returns: number }
      sweep_stay_completed: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      sync_inventory_for_charge: {
        Args: { p_charge_id: string }
        Returns: undefined
      }
      update_booking_payment_atomic: {
        Args: { p_actor_email?: string; p_id: string; p_patch: Json }
        Returns: {
          amount: number
          booking_id: string
          collected_by: string
          created_at: string
          customer_id: string | null
          id: string
          is_refund: boolean
          notes: string | null
          occurred_at: string
          ocr_amount_unverified: boolean | null
          ocr_corrections: Json | null
          ocr_data: Json | null
          ocr_extracted_payee: string | null
          ocr_extracted_text: string | null
          ocr_flag_cleared_at: string | null
          ocr_flag_cleared_by: string | null
          ocr_image_path: string | null
          ocr_payee_unverified: boolean | null
          ocr_verified_at: string | null
          ota_import_key: string | null
          paid_to: string | null
          payment_mode: string
          razorpay_method: string | null
          razorpay_order_id: string | null
          razorpay_payment_id: string | null
          razorpay_signature: string | null
          refund_reason: string | null
          updated_at: string
          user_id: string
          utr: string | null
        }
        SetofOptions: {
          from: "*"
          to: "booking_payments"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      update_draft_stay_atomic: {
        Args: { p_booking: Json; p_booking_id: string; p_items?: Json }
        Returns: undefined
      }
      user_effective_permissions: {
        Args: { _user_id: string }
        Returns: {
          permission_key: string
          source: string
        }[]
      }
    }
    Enums: {
      activity_type:
        | "created"
        | "edited"
        | "status_changed"
        | "whatsapp_sent"
        | "pdf_generated"
        | "followup_added"
        | "followup_completed"
        | "converted"
        | "note_added"
        | "deleted"
        | "duplicated"
      app_role:
        | "admin"
        | "staff"
        | "owner"
        | "reception"
        | "fo_staff"
        | "housekeeping"
        | "kitchen"
      attendance_status: "Present" | "Absent" | "HalfDay" | "Leave"
      booking_item_status:
        | "Confirmed"
        | "Checked-In"
        | "Checked-Out"
        | "Cancelled"
        | "No-Show"
        | "Removed"
      booking_status:
        | "Draft"
        | "Confirmed"
        | "Cancelled"
        | "Advance Paid"
        | "Full Paid"
        | "Stay Completed"
        | "Pending"
        | "Checked-In"
        | "Checked-Out"
        | "No-Show"
      complaint_priority: "Low" | "Medium" | "High" | "Critical"
      complaint_status: "Open" | "In Progress" | "Resolved"
      complaint_type: "Room" | "General"
      conversion_event_status:
        | "queued"
        | "processing"
        | "sent"
        | "failed"
        | "skipped"
      hk_exception_reason: "service_not_required" | "do_not_disturb"
      housekeeping_status:
        | "ready"
        | "dirty"
        | "cleaning"
        | "needs_service"
        | "servicing"
        | "out_of_service"
      housekeeping_task_state: "open" | "in_progress" | "done" | "skipped"
      housekeeping_task_type: "checkout_clean" | "continue_service"
      inventory_movement_reason:
        | "stock_in"
        | "stock_out"
        | "auto_charge"
        | "auto_housekeeping"
        | "reconciliation_adjust"
        | "wastage"
        | "correction"
      laundry_batch_state: "sent" | "returned" | "cancelled"
      laundry_queue_state: "queued" | "sent" | "returned" | "written_off"
      lead_status: "Interested" | "Abandoned" | "Converted" | "Lost"
      quote_status:
        | "Pending"
        | "Sent"
        | "Negotiating"
        | "Converted"
        | "No Response"
        | "Failed"
        | "Lost"
        | "Draft"
        | "Negotiation"
        | "Confirmed"
        | "Cancelled"
        | "Completed"
        | "Expired"
        | "Checked In"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      activity_type: [
        "created",
        "edited",
        "status_changed",
        "whatsapp_sent",
        "pdf_generated",
        "followup_added",
        "followup_completed",
        "converted",
        "note_added",
        "deleted",
        "duplicated",
      ],
      app_role: [
        "admin",
        "staff",
        "owner",
        "reception",
        "fo_staff",
        "housekeeping",
        "kitchen",
      ],
      attendance_status: ["Present", "Absent", "HalfDay", "Leave"],
      booking_item_status: [
        "Confirmed",
        "Checked-In",
        "Checked-Out",
        "Cancelled",
        "No-Show",
        "Removed",
      ],
      booking_status: [
        "Draft",
        "Confirmed",
        "Cancelled",
        "Advance Paid",
        "Full Paid",
        "Stay Completed",
        "Pending",
        "Checked-In",
        "Checked-Out",
        "No-Show",
      ],
      complaint_priority: ["Low", "Medium", "High", "Critical"],
      complaint_status: ["Open", "In Progress", "Resolved"],
      complaint_type: ["Room", "General"],
      conversion_event_status: [
        "queued",
        "processing",
        "sent",
        "failed",
        "skipped",
      ],
      hk_exception_reason: ["service_not_required", "do_not_disturb"],
      housekeeping_status: [
        "ready",
        "dirty",
        "cleaning",
        "needs_service",
        "servicing",
        "out_of_service",
      ],
      housekeeping_task_state: ["open", "in_progress", "done", "skipped"],
      housekeeping_task_type: ["checkout_clean", "continue_service"],
      inventory_movement_reason: [
        "stock_in",
        "stock_out",
        "auto_charge",
        "auto_housekeeping",
        "reconciliation_adjust",
        "wastage",
        "correction",
      ],
      laundry_batch_state: ["sent", "returned", "cancelled"],
      laundry_queue_state: ["queued", "sent", "returned", "written_off"],
      lead_status: ["Interested", "Abandoned", "Converted", "Lost"],
      quote_status: [
        "Pending",
        "Sent",
        "Negotiating",
        "Converted",
        "No Response",
        "Failed",
        "Lost",
        "Draft",
        "Negotiation",
        "Confirmed",
        "Cancelled",
        "Completed",
        "Expired",
        "Checked In",
      ],
    },
  },
} as const
