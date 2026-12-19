import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/operations")({ component: OpsLayout });

function OpsLayout() {
  return (
    <div className="px-3 md:px-6 py-4 md:py-6 max-w-[1200px]">
      <Outlet />
    </div>
  );
}
