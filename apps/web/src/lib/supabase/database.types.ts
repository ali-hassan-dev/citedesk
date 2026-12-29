
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "conversations": {
                  Row: {
                    "channel": string,"created_at": string,"created_by": string | null,"id": string,"last_message_at": string,"site": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "channel"?: string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"last_message_at"?: string,"site"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "channel"?: string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"last_message_at"?: string,"site"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "conversations_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"document_chunks": {
                  Row: {
                    "content": string,"document_id": string,"embedding": unknown,"fts": unknown,"fts_exact": unknown,"heading": string,"id": number,"ordinal": number,"page_end": number | null,"page_start": number | null,"run_id": string,"token_count": number,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "content": string,"document_id": string,"embedding"?: unknown,"fts"?: never,"fts_exact"?: never,"heading"?: string,"id"?: never,"ordinal": number,"page_end"?: number | null,"page_start"?: number | null,"run_id": string,"token_count": number,"workspace_id": string
                  }
                  Update: {
                    "content"?: string,"document_id"?: string,"embedding"?: unknown,"fts"?: never,"fts_exact"?: never,"heading"?: string,"id"?: never,"ordinal"?: number,"page_end"?: number | null,"page_start"?: number | null,"run_id"?: string,"token_count"?: number,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "document_chunks_document_id_fkey"
      columns: ["document_id"]
isOneToOne: false
      referencedRelation: "documents"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "document_chunks_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "indexing_runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "document_chunks_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"documents": {
                  Row: {
                    "active_run_id": string | null,"content_sha256": string | null,"content_type": string,"created_at": string,"duplicate_of": string | null,"error_code": string | null,"extension": string,"id": string,"index_duration_ms": number | null,"index_progress_done": number | null,"index_progress_total": number | null,"indexed_at": string | null,"indexed_model": string | null,"name": string,"refresh_error_code": string | null,"section_count": number | null,"size_bytes": number | null,"source_url": string | null,"status": string,"storage_path": string | null,"updated_at": string,"uploaded_by": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active_run_id"?: string | null,"content_sha256"?: string | null,"content_type": string,"created_at"?: string,"duplicate_of"?: string | null,"error_code"?: string | null,"extension": string,"id"?: string,"index_duration_ms"?: number | null,"index_progress_done"?: number | null,"index_progress_total"?: number | null,"indexed_at"?: string | null,"indexed_model"?: string | null,"name": string,"refresh_error_code"?: string | null,"section_count"?: number | null,"size_bytes"?: number | null,"source_url"?: string | null,"status"?: string,"storage_path"?: never,"updated_at"?: string,"uploaded_by"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "active_run_id"?: string | null,"content_sha256"?: string | null,"content_type"?: string,"created_at"?: string,"duplicate_of"?: string | null,"error_code"?: string | null,"extension"?: string,"id"?: string,"index_duration_ms"?: number | null,"index_progress_done"?: number | null,"index_progress_total"?: number | null,"indexed_at"?: string | null,"indexed_model"?: string | null,"name"?: string,"refresh_error_code"?: string | null,"section_count"?: number | null,"size_bytes"?: number | null,"source_url"?: string | null,"status"?: string,"storage_path"?: never,"updated_at"?: string,"uploaded_by"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "documents_active_run_id_fkey"
      columns: ["active_run_id"]
isOneToOne: false
      referencedRelation: "indexing_runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "documents_duplicate_of_fkey"
      columns: ["duplicate_of"]
isOneToOne: false
      referencedRelation: "documents"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "documents_uploaded_by_fkey"
      columns: ["uploaded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "documents_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"indexing_runs": {
                  Row: {
                    "content_sha256": string | null,"cpu_ms": number,"document_id": string,"document_name": string | null,"embedding_model": string,"finished_at": string | null,"id": string,"job_id": string | null,"page_count": number | null,"section_count": number,"sections_embedded": number,"started_at": string,"status": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "content_sha256"?: string | null,"cpu_ms"?: number,"document_id": string,"document_name"?: string | null,"embedding_model": string,"finished_at"?: string | null,"id"?: string,"job_id"?: string | null,"page_count"?: number | null,"section_count": number,"sections_embedded"?: number,"started_at"?: string,"status"?: string,"workspace_id": string
                  }
                  Update: {
                    "content_sha256"?: string | null,"cpu_ms"?: number,"document_id"?: string,"document_name"?: string | null,"embedding_model"?: string,"finished_at"?: string | null,"id"?: string,"job_id"?: string | null,"page_count"?: number | null,"section_count"?: number,"sections_embedded"?: number,"started_at"?: string,"status"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "indexing_runs_document_id_fkey"
      columns: ["document_id"]
isOneToOne: false
      referencedRelation: "documents"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "indexing_runs_job_id_fkey"
      columns: ["job_id"]
isOneToOne: false
      referencedRelation: "ingestion_jobs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "indexing_runs_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"ingestion_jobs": {
                  Row: {
                    "attempts": number,"created_at": string,"document_id": string,"finished_at": string | null,"id": string,"last_error_code": string | null,"lease_id": string | null,"locked_until": string | null,"run_after": string,"started_at": string | null,"status": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"created_at"?: string,"document_id": string,"finished_at"?: string | null,"id"?: string,"last_error_code"?: string | null,"lease_id"?: string | null,"locked_until"?: string | null,"run_after"?: string,"started_at"?: string | null,"status"?: string,"workspace_id": string
                  }
                  Update: {
                    "attempts"?: number,"created_at"?: string,"document_id"?: string,"finished_at"?: string | null,"id"?: string,"last_error_code"?: string | null,"lease_id"?: string | null,"locked_until"?: string | null,"run_after"?: string,"started_at"?: string | null,"status"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "ingestion_jobs_document_id_fkey"
      columns: ["document_id"]
isOneToOne: false
      referencedRelation: "documents"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ingestion_jobs_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"messages": {
                  Row: {
                    "best_similarity": number | null,"content": string,"conversation_id": string,"cost_usd": number | null,"created_at": string,"finished_at": string | null,"first_word_ms": number | null,"id": string,"input_tokens": number | null,"model": string | null,"neurons": number | null,"output_tokens": number | null,"position": number,"reason": string | null,"role": string,"searched_for": string | null,"sources": NonNullable<Json>,"status": string | null,"thinking_tokens": number | null,"total_ms": number | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "best_similarity"?: number | null,"content"?: string,"conversation_id": string,"cost_usd"?: number | null,"created_at"?: string,"finished_at"?: string | null,"first_word_ms"?: number | null,"id"?: string,"input_tokens"?: number | null,"model"?: string | null,"neurons"?: number | null,"output_tokens"?: number | null,"position"?: never,"reason"?: string | null,"role": string,"searched_for"?: string | null,"sources"?: NonNullable<Json>,"status"?: string | null,"thinking_tokens"?: number | null,"total_ms"?: number | null,"workspace_id": string
                  }
                  Update: {
                    "best_similarity"?: number | null,"content"?: string,"conversation_id"?: string,"cost_usd"?: number | null,"created_at"?: string,"finished_at"?: string | null,"first_word_ms"?: number | null,"id"?: string,"input_tokens"?: number | null,"model"?: string | null,"neurons"?: number | null,"output_tokens"?: number | null,"position"?: never,"reason"?: string | null,"role"?: string,"searched_for"?: string | null,"sources"?: NonNullable<Json>,"status"?: string | null,"thinking_tokens"?: number | null,"total_ms"?: number | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "messages_conversation_id_fkey"
      columns: ["conversation_id"]
isOneToOne: false
      referencedRelation: "conversations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "messages_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "avatar_url": string | null,"created_at": string,"display_name": string,"email": string,"id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "avatar_url"?: string | null,"created_at"?: string,"display_name": string,"email": string,"id": string,"updated_at"?: string
                  }
                  Update: {
                    "avatar_url"?: string | null,"created_at"?: string,"display_name"?: string,"email"?: string,"id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"widget_starters": {
                  Row: {
                    "answer": string | null,"answered_at": string | null,"fresh_from": string,"position": number,"question": string,"sources": NonNullable<Json>,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "answer"?: string | null,"answered_at"?: string | null,"fresh_from"?: string,"position": number,"question": string,"sources"?: NonNullable<Json>,"workspace_id": string
                  }
                  Update: {
                    "answer"?: string | null,"answered_at"?: string | null,"fresh_from"?: string,"position"?: number,"question"?: string,"sources"?: NonNullable<Json>,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "widget_starters_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "widgets"
      referencedColumns: ["workspace_id"]
    }
                  ]
                },"widgets": {
                  Row: {
                    "bot_name": string,"color": string,"created_at": string,"documents_public_at": string | null,"enabled": boolean,"greeting": string,"public_key": string,"sites": (string)[],"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "bot_name": string,"color"?: string,"created_at"?: string,"documents_public_at"?: string | null,"enabled"?: boolean,"greeting"?: string,"public_key"?: string,"sites"?: (string)[],"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "bot_name"?: string,"color"?: string,"created_at"?: string,"documents_public_at"?: string | null,"enabled"?: boolean,"greeting"?: string,"public_key"?: string,"sites"?: (string)[],"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "widgets_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: true
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"workspace_invites": {
                  Row: {
                    "created_at": string,"email": string,"expires_at": string,"id": string,"invited_by": string | null,"role": Database["public"]['Enums']["workspace_role"],"token_hash": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"email": string,"expires_at"?: string,"id"?: string,"invited_by"?: string | null,"role": Database["public"]['Enums']["workspace_role"],"token_hash": string,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"email"?: string,"expires_at"?: string,"id"?: string,"invited_by"?: string | null,"role"?: Database["public"]['Enums']["workspace_role"],"token_hash"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "workspace_invites_invited_by_fkey"
      columns: ["invited_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "workspace_invites_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"workspace_members": {
                  Row: {
                    "created_at": string,"role": Database["public"]['Enums']["workspace_role"],"user_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"role": Database["public"]['Enums']["workspace_role"],"user_id": string,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"role"?: Database["public"]['Enums']["workspace_role"],"user_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "workspace_members_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "workspace_members_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"workspaces": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"name": string,"plan": string,"slug": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name": string,"plan"?: string,"slug": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name"?: string,"plan"?: string,"slug"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "workspaces_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "accept_invite":
{ Args: { "p_token": string }; Returns: string
                           },
"chat_begin":
{ Args: { "p_message_id": string,"p_payload": string,"p_signature": string,"p_timestamp": number }; Returns: {
              "conversation_id": string,"outcome": string
            }[]
                           },
"chat_finish":
{ Args: { "p_message_id": string,"p_payload": string,"p_signature": string,"p_timestamp": number }; Returns: undefined
                           },
"chat_reserve":
{ Args: { "p_message_id": string,"p_payload": string,"p_signature": string,"p_timestamp": number }; Returns: boolean
                           },
"create_workspace":
{ Args: { "p_name": string }; Returns: {
              "created_at": string,
"created_by": string | null,
"id": string,
"name": string,
"plan": string,
"slug": string,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "workspaces"
        isOneToOne: true
        isSetofReturn: false
      } },
"document_usage":
{ Args: { "p_workspace_id": string }; Returns: {
              "document_count": number,"max_documents": number,"max_sections": number,"max_total_bytes": number,"max_uploads_per_hour": number,"section_count": number,"total_bytes": number
            }[]
                           },
"get_invite_preview":
{ Args: { "p_token": string }; Returns: {
              "email": string,"expired": boolean,"role": Database["public"]['Enums']["workspace_role"],"workspace_name": string
            }[]
                           },
"import_web_page":
{ Args: { "p_url": string,"p_workspace_id": string }; Returns: {
              "document_id": string,"job_id": string
            }[]
                           },
"ingest_add_sections":
{ Args: { "p_job_id": string,"p_lease_id": string,"p_run_id": string,"p_sections": Json }; Returns: number
                           },
"ingest_begin_indexing":
{ Args: { "p_content_sha256": string,"p_document_name"?: string,"p_embedding_model": string,"p_job_id": string,"p_lease_id": string,"p_page_count": number,"p_section_count": number,"p_size_bytes": number }; Returns: Json
                           },
"ingest_claim_due_jobs":
{ Args: { "p_max_jobs"?: number }; Returns: {
              "attempt": number,"document_id": string,"document_name": string,"extension": string,"job_id": string,"lease_id": string,"storage_path": string,"workspace_id": string
            }[]
                           },
"ingest_claim_job":
{ Args: { "p_job_id": string }; Returns: {
              "attempt": number,"document_id": string,"document_name": string,"extension": string,"job_id": string,"lease_id": string,"storage_path": string,"workspace_id": string
            }[]
                           },
"ingest_continue_later":
{ Args: { "p_job_id": string,"p_lease_id": string }; Returns: string
                           },
"ingest_fail_job":
{ Args: { "p_error_code": string,"p_job_id": string,"p_lease_id": string,"p_permanent": boolean }; Returns: string
                           },
"ingest_finish_cleanup":
{ Args: { "p_ids": (number)[] }; Returns: number
                           },
"ingest_finish_indexing":
{ Args: { "p_job_id": string,"p_lease_id": string,"p_run_id": string }; Returns: string
                           },
"ingest_housekeeping":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"ingest_indexing_state":
{ Args: { "p_job_id": string,"p_lease_id": string }; Returns: {
              "run_id": string,"section_count": number,"sections_embedded": number,"sections_saved": number
            }[]
                           },
"ingest_pending_sections":
{ Args: { "p_job_id": string,"p_lease_id": string,"p_limit": number,"p_run_id": string }; Returns: {
              "content": string,"heading": string,"ordinal": number
            }[]
                           },
"ingest_record_cpu":
{ Args: { "p_cpu_ms": number,"p_job_id": string }; Returns: undefined
                           },
"ingest_save_embeddings":
{ Args: { "p_embeddings": Json,"p_job_id": string,"p_lease_id": string,"p_run_id": string }; Returns: number
                           },
"ingest_source_url":
{ Args: { "p_job_id": string,"p_lease_id": string }; Returns: string
                           },
"ingest_take_cleanup_batch":
{ Args: { "p_limit"?: number }; Returns: {
              "bucket_id": string,"id": number,"object_path": string
            }[]
                           },
"queue_document":
{ Args: { "p_document_id": string }; Returns: string
                           },
"reindex_document":
{ Args: { "p_document_id": string }; Returns: string
                           },
"retry_document":
{ Args: { "p_document_id": string }; Returns: string
                           },
"search_chunks":
{ Args: { "p_k"?: number,"p_query_embedding": unknown,"p_query_text": string,"p_workspace_id": string }; Returns: {
              "chunk_id": number,"content": string,"document_id": string,"document_name": string,"heading": string,"keyword_rank": number,"page_end": number,"page_start": number,"rrf_score": number,"similarity": number,"snippet": string
            }[]
                           },
"start_document_upload":
{ Args: { "p_content_type": string,"p_extension": string,"p_name": string,"p_size_bytes": number,"p_workspace_id": string }; Returns: {
              "document_id": string,"storage_path": string
            }[]
                           },
"visitor_usage":
{ Args: { "p_reserve": number,"p_workspace_id": string }; Returns: {
              "has_room": boolean,"max_neurons": number,"neurons": number,"questions": number
            }[]
                           },
"widget_begin":
{ Args: { "p_id": string,"p_payload": string,"p_signature": string,"p_timestamp": number }; Returns: {
              "conversation_id": string,"earlier": Json,"outcome": string,"workspace_id": string
            }[]
                           },
"widget_chat":
{ Args: { "p_id": string,"p_payload": string,"p_signature": string,"p_timestamp": number }; Returns: {
              "content": string,"id": string,"reason": string,"role": string,"searched_for": string,"sources": Json,"status": string
            }[]
                           },
"widget_finish":
{ Args: { "p_id": string,"p_payload": string,"p_signature": string,"p_timestamp": number }; Returns: undefined
                           },
"widget_reserve":
{ Args: { "p_id": string,"p_payload": string,"p_signature": string,"p_timestamp": number }; Returns: boolean
                           },
"widget_search":
{ Args: { "p_id": string,"p_payload": string,"p_signature": string,"p_timestamp": number }; Returns: {
              "chunk_id": number,"content": string,"document_id": string,"document_name": string,"heading": string,"keyword_rank": number,"page_end": number,"page_start": number,"rrf_score": number,"similarity": number,"snippet": string
            }[]
                           },
"widget_settings":
{ Args: { "p_id": string,"p_payload": string,"p_signature": string,"p_timestamp": number }; Returns: {
              "bot_name": string,"color": string,"greeting": string,"has_room": boolean,"site_allowed": boolean,"starters": Json
            }[]
                           },
"widget_source":
{ Args: { "p_id": string,"p_payload": string,"p_signature": string,"p_timestamp": number }; Returns: {
              "content": string,"document_name": string,"heading": string,"page_end": number,"page_start": number
            }[]
                           }
          }
          Enums: {
            "workspace_role": "owner"|"admin"|"agent"
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            "workspace_role": ["owner", "admin", "agent"]
          }
        }
} as const
