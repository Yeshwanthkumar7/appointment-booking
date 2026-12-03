-- Enable btree_gist so UUID (=) and tstzrange (&&) can share a GiST exclusion index
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Prevent overlapping confirmed bookings for the same business at the database level.
-- tstzrange uses default '[)' bounds, allowing back-to-back bookings (e.g. 10:00-10:30 and 10:30-11:00).
ALTER TABLE "bookings"
ADD CONSTRAINT "bookings_no_overlapping_confirmed"
EXCLUDE USING gist (
  "business_id" WITH =,
  tstzrange("starts_at", "ends_at") WITH &&
)
WHERE ("status" = 'confirmed');
