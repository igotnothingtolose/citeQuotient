import type { LegalDocument } from '@cq/config/legal';

/**
 * The part of the database the web app reaches through the Data API, written by hand in the shape
 * `supabase gen types` produces, so queries and their results are typed. Each step adds what its
 * screens use; the web integration tests run every query typed here against the real schema.
 */
export interface Database {
  public: {
    Tables: {
      consents: {
        Row: {
          id: string;
          user_id: string;
          document: LegalDocument;
          version: string;
          accepted_at: string;
        };
        /** user_id defaults to the signed-in person; the policies allow no one else. */
        Insert: { document: LegalDocument; version: string };
        Update: { [_ in never]: never };
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
    Functions: {
      record_auth_attempt: {
        Args: { p_bucket: string; p_window_seconds: number };
        Returns: { attempts: number; window_ends_at: string }[];
      };
    };
    Enums: { consent_document: LegalDocument };
    CompositeTypes: { [_ in never]: never };
  };
}
