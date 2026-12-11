GRANT SELECT ON public.kitchens TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.kitchens TO authenticated;
GRANT ALL ON public.kitchens TO service_role;

GRANT SELECT ON public.menu_items TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.menu_items TO authenticated;
GRANT ALL ON public.menu_items TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.food_orders TO authenticated;
GRANT ALL ON public.food_orders TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.food_order_kots TO authenticated;
GRANT ALL ON public.food_order_kots TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.food_order_items TO authenticated;
GRANT ALL ON public.food_order_items TO service_role;

REVOKE EXECUTE ON FUNCTION public.is_kitchen_role() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.current_assigned_kitchen_id() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.has_kitchen_access(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_kitchen_role() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_assigned_kitchen_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_kitchen_access(uuid) TO authenticated, service_role;
