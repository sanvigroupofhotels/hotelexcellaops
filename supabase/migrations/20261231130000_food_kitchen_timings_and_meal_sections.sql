-- Add flexible per-kitchen service hours and meal-section super-classification.
-- Backward-compatible defaults:
--   service_hours IS NULL => open throughout the global 07:00–22:25 IST ordering window.
--   default_meal_section / meal_section IS NULL => UI/server fallback classifier applies.

ALTER TABLE public.kitchens
  ADD COLUMN IF NOT EXISTS service_hours jsonb NULL,
  ADD COLUMN IF NOT EXISTS default_meal_section text NULL
    CHECK (
      default_meal_section IS NULL
      OR default_meal_section IN ('tiffins', 'lunch_dinner', 'beverages', 'snacks', 'desserts')
    );

ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS meal_section text NULL
    CHECK (
      meal_section IS NULL
      OR meal_section IN ('tiffins', 'lunch_dinner', 'beverages', 'snacks', 'desserts')
    );
