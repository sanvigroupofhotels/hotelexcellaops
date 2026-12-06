import { Building2, Check, ChevronDown } from "lucide-react";
import { useProperty } from "@/context/property-context";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export function PropertySwitcher({ variant = "default" }: { variant?: "default" | "compact" }) {
  const { activeProperty, activePropertyId, canSwitchProperty, isLoading, properties, setActivePropertyId } = useProperty();
  const label = activeProperty?.name ?? (isLoading ? "Loading property" : "Hotel Excella");
  const buttonClass = cn(
    "justify-start border-gold/30 bg-gold-soft/30 text-foreground hover:bg-gold-soft/50",
    variant === "compact" ? "h-8 max-w-40 px-2 text-xs" : "h-9 w-full px-2.5 text-xs",
  );
  const content = <><Building2 className="h-3.5 w-3.5 shrink-0 text-gold" /><span className="truncate">{label}</span>{canSwitchProperty && <ChevronDown className="ml-auto h-3.5 w-3.5 text-muted-foreground" />}</>;

  if (!canSwitchProperty) {
    return <div className={cn("inline-flex items-center gap-2 rounded-md border px-2.5", buttonClass)}>{content}</div>;
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className={buttonClass} disabled={isLoading || properties.length === 0}>
          {content}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={variant === "compact" ? "center" : "start"} className="z-[70] min-w-56 border-gold/30">
        {properties.map((property) => (
          <DropdownMenuItem key={property.id} onSelect={() => setActivePropertyId(property.id)} className="gap-2 py-2">
            <Building2 className="h-4 w-4 text-gold" />
            <span className="flex-1">{property.name}</span>
            {property.id === activePropertyId && <Check className="h-4 w-4 text-gold" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
